use super::neighbours::NeighbourScratch;
use super::params::{
    circular_centre, growth, kernel_support, pointer_radial_profile, reset, sense_kernel,
    shell_kernel, torus_delta, wrap, Particle, CROSS_MOTION_BOOST, CROSS_SENSE, MAX_SPEED,
    MOTION_SCALE, POINTER_CORE_RADIUS, POINTER_REACH, POINTER_RESPONSE, REPULSION_RADIUS,
    REPULSION_STRENGTH, SENSE_RADIUS, SPECIES,
};

#[derive(Clone, Copy, Debug)]
pub(super) struct PointerCommand {
    pub(super) x: f32,
    pub(super) y: f32,
    pub(super) strength: f32,
    pub(super) twist: f32,
}

impl PointerCommand {
    fn is_active(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.strength.is_finite()
            && self.twist.is_finite()
            && (self.strength.abs() > f32::EPSILON || self.twist.abs() > f32::EPSILON)
    }
}

pub(super) fn update_energies_and_derivatives(
    particles: &mut [Particle],
    scratch: &mut NeighbourScratch,
) {
    let count = particles.len();
    reset(&mut scratch.growth_derivatives, count);
    scratch.forces.clear();
    scratch.forces.resize(count, (0.0, 0.0));

    for (index, particle) in particles.iter_mut().enumerate() {
        let species = SPECIES[particle.species as usize];
        let field = scratch.fields[index];
        let growth = growth(field, species);
        particle.energy = scratch.repulsion[index] - growth + scratch.cross[index] * 0.045;
        scratch.growth_derivatives[index] =
            growth * -2.0 * (field - species.growth_target) / species.growth_width.powi(2);
    }
}

pub(super) fn accumulate_pair_forces(
    particles: &[Particle],
    scratch: &mut NeighbourScratch,
    ecology: f32,
) {
    let cross_gain = CROSS_MOTION_BOOST * ecology;
    for pair in &scratch.pairs {
        let a = pair.a as usize;
        let b = pair.b as usize;
        let species_a = particles[a].species as usize;
        let species_b = particles[b].species as usize;
        let distance = pair.distance;

        // Shared symmetric parts of the derivative.
        let repulsion_derivative = if distance < REPULSION_RADIUS {
            -REPULSION_STRENGTH * (1.0 - distance / REPULSION_RADIUS) / REPULSION_RADIUS
        } else {
            0.0
        };

        let mut derivative_a = repulsion_derivative;
        let mut derivative_b = repulsion_derivative;
        if species_a == species_b {
            let species = SPECIES[species_a];
            if distance <= kernel_support(species) {
                let kernel = shell_kernel(distance, species);
                let kernel_derivative = kernel * -2.0 * (distance - species.kernel_radius)
                    / species.kernel_width.powi(2);
                derivative_a += -scratch.growth_derivatives[a] * kernel_derivative;
                derivative_b += -scratch.growth_derivatives[b] * kernel_derivative;
            }
        } else if distance <= SENSE_RADIUS {
            let sensed = sense_kernel(distance) * -2.0 * distance / SENSE_RADIUS.powi(2);
            derivative_a += CROSS_SENSE[species_a][species_b] * sensed * cross_gain;
            derivative_b += CROSS_SENSE[species_b][species_a] * sensed * cross_gain;
        }

        // The derivative is projected along the vector pointing away from
        // the neighbour; this makes a negative overlap derivative repel.
        let motion_a = SPECIES[species_a].motion;
        let motion_b = SPECIES[species_b].motion;
        let inv_distance = 1.0 / distance;
        let unit_x = pair.dx * inv_distance;
        let unit_y = pair.dy * inv_distance;
        let force_a = -derivative_a * MOTION_SCALE * motion_a;
        let force_b = -derivative_b * MOTION_SCALE * motion_b;
        scratch.forces[a].0 += force_a * unit_x;
        scratch.forces[a].1 += force_a * unit_y;
        scratch.forces[b].0 -= force_b * unit_x;
        scratch.forces[b].1 -= force_b * unit_y;
    }
}

pub(super) fn apply_pointer_forces(
    particles: &[Particle],
    forces: &mut [(f32, f32)],
    pointer: PointerCommand,
) {
    if !pointer.is_active() {
        return;
    }
    for (index, particle) in particles.iter().enumerate() {
        let (dx, dy) = torus_delta(pointer.x, pointer.y, particle.x, particle.y);
        let distance_sq = dx * dx + dy * dy;
        let distance = distance_sq.sqrt().max(0.035);
        let falloff = (-distance_sq / POINTER_REACH.powi(2)).exp();
        let core = (-distance_sq / POINTER_CORE_RADIUS.powi(2)).exp();
        let response = POINTER_RESPONSE[particle.species as usize];
        let radial_profile = pointer_radial_profile(pointer.strength, falloff, core);
        let radial = pointer.strength * radial_profile * response / distance;
        let tangential = pointer.twist * 0.090 * falloff * response / distance;
        forces[index].0 += dx * radial - dy * tangential;
        forces[index].1 += dy * radial + dx * tangential;
    }
}

pub(super) fn apply_settle_forces(particles: &[Particle], forces: &mut [(f32, f32)], settle: bool) {
    if !settle {
        return;
    }
    let (centre_x, centre_y) = circular_centre(particles);
    for (index, particle) in particles.iter().enumerate() {
        let (dx, dy) = torus_delta(centre_x, centre_y, particle.x, particle.y);
        forces[index].0 = forces[index].0 * 0.3 + dx * 0.16;
        forces[index].1 = forces[index].1 * 0.3 + dy * 0.16;
    }
}

pub(super) fn integrate_particles(particles: &mut [Particle], forces: &[(f32, f32)], dt: f32) {
    for (particle, (force_x, force_y)) in particles.iter_mut().zip(forces) {
        let magnitude = (force_x * force_x + force_y * force_y).sqrt();
        let scale = if magnitude > MAX_SPEED {
            MAX_SPEED / magnitude
        } else {
            1.0
        };
        particle.vx = force_x * scale;
        particle.vy = force_y * scale;
        particle.speed = (particle.vx * particle.vx + particle.vy * particle.vy).sqrt();
        particle.x = wrap(particle.x + particle.vx * dt);
        particle.y = wrap(particle.y + particle.vy * dt);
    }
}
