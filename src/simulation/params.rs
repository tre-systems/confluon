use std::f32::consts::{PI, TAU};

pub(super) const DEFAULT_PARTICLES: usize = 2_000;
pub(super) const MAX_PARTICLES: usize = 4_096;
pub(super) const MIN_PARTICLES: usize = 24;
pub(super) const SNAPSHOT_STRIDE: usize = 4;
pub(super) const METRIC_COUNT: usize = 7;
pub(super) const FORMATION_STRIDE: usize = 4;
pub(super) const MAX_SPEED: f32 = 0.48;
pub(super) const MAX_DT: f32 = 0.04;
pub(super) const MIN_ECOLOGY: f32 = 0.25;
pub(super) const MAX_ECOLOGY: f32 = 1.8;
pub(super) const REPULSION_RADIUS: f32 = 0.018;
pub(super) const REPULSION_STRENGTH: f32 = 0.56;
pub(super) const MOTION_SCALE: f32 = 0.0009;
pub(super) const FORMATION_DISTANCE: f32 = 0.078;
pub(super) const SPECIES_COUNT: usize = 3;
pub(super) const COLONY_COUNT: usize = 24;
pub(super) const SENSE_RADIUS: f32 = 0.24;
pub(super) const CROSS_MOTION_BOOST: f32 = 2.5;
pub(super) const POINTER_REACH: f32 = 0.42;
pub(super) const POINTER_CORE_RADIUS: f32 = 0.075;
pub(super) const POINTER_RESPONSE: [f32; SPECIES_COUNT] = [1.0, 0.88, 1.12];
pub(super) const GRID_SIDE: usize = 8;
pub(super) const MAX_FORMATION_VOICES: usize = 8;

#[derive(Clone, Copy, Debug)]
pub(super) struct Species {
    pub(super) kernel_radius: f32,
    pub(super) kernel_width: f32,
    pub(super) kernel_weight: f32,
    pub(super) growth_target: f32,
    pub(super) growth_width: f32,
    pub(super) motion: f32,
}

pub(super) const SPECIES: [Species; SPECIES_COUNT] = [
    Species {
        kernel_radius: 0.063,
        kernel_width: 0.017,
        kernel_weight: 0.035,
        growth_target: 0.46,
        growth_width: 0.12,
        motion: 0.96,
    },
    Species {
        kernel_radius: 0.054,
        kernel_width: 0.014,
        kernel_weight: 0.041,
        growth_target: 0.50,
        growth_width: 0.11,
        motion: 1.04,
    },
    Species {
        kernel_radius: 0.072,
        kernel_width: 0.019,
        kernel_weight: 0.031,
        growth_target: 0.42,
        growth_width: 0.13,
        motion: 0.90,
    },
];

// A cyclic, deliberately non-symmetric ecology. Negative values attract and
// positive values avoid. The forces are weaker and longer-range than each
// population's own formation rule, so cells keep their internal organisation.
pub(super) const CROSS_SENSE: [[f32; SPECIES_COUNT]; SPECIES_COUNT] =
    [[0.0, -0.18, 0.25], [0.27, 0.0, -0.16], [-0.17, 0.23, 0.0]];

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Particle {
    pub(super) x: f32,
    pub(super) y: f32,
    pub(super) vx: f32,
    pub(super) vy: f32,
    pub(super) energy: f32,
    pub(super) speed: f32,
    pub(super) species: u8,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct SmallRng(u64);

impl SmallRng {
    pub(super) fn new(seed: u32) -> Self {
        let mixed = (u64::from(seed) << 1) | 1;
        Self(mixed ^ 0x9e37_79b9_7f4a_7c15)
    }

    pub(super) fn next_u32(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        (x >> 16) as u32
    }

    pub(super) fn unit(&mut self) -> f32 {
        self.next_u32() as f32 / u32::MAX as f32
    }
}

pub(super) fn populate_colonies(particles: &mut Vec<Particle>, count: usize, rng: &mut SmallRng) {
    let phase = rng.unit() * TAU;
    for index in 0..count {
        let colony = index * COLONY_COUNT / count;
        let species = colony % SPECIES_COUNT;
        let (ring_count, ring_index, centre_radius, ring_phase) = if colony < 8 {
            (8.0, colony as f32, 0.30, 0.0)
        } else {
            (16.0, (colony - 8) as f32, 0.72, 0.11)
        };
        let angle = phase + ring_phase + ring_index * TAU / ring_count + (rng.unit() - 0.5) * 0.10;
        let centre_radius = centre_radius + (rng.unit() - 0.5) * 0.05;
        let centre_x = angle.cos() * centre_radius;
        let centre_y = angle.sin() * centre_radius;
        let jitter_angle = rng.unit() * TAU;
        let jitter_radius = rng.unit().sqrt() * (0.068 + species as f32 * 0.004);
        particles.push(Particle {
            x: wrap(centre_x + jitter_angle.cos() * jitter_radius),
            y: wrap(centre_y + jitter_angle.sin() * jitter_radius),
            species: species as u8,
            ..Particle::default()
        });
    }
}

pub(super) fn shell_kernel(distance: f32, species: Species) -> f32 {
    let normalized = (distance - species.kernel_radius) / species.kernel_width;
    (-normalized * normalized).exp() * species.kernel_weight
}

pub(super) fn kernel_support(species: Species) -> f32 {
    species.kernel_radius + species.kernel_width * 3.5
}

pub(super) fn max_support() -> f32 {
    SPECIES.iter().fold(SENSE_RADIUS, |acc, species| {
        acc.max(kernel_support(*species))
    })
}

pub(super) fn growth(field: f32, species: Species) -> f32 {
    let normalized = (field - species.growth_target) / species.growth_width;
    (-normalized * normalized).exp()
}

pub(super) fn sense_kernel(distance: f32) -> f32 {
    let normalized = distance / (SENSE_RADIUS * 0.62);
    (-normalized * normalized).exp()
}

pub(super) fn wrap(value: f32) -> f32 {
    (value + 1.0).rem_euclid(2.0) - 1.0
}

pub(super) fn torus_delta(to_x: f32, to_y: f32, from_x: f32, from_y: f32) -> (f32, f32) {
    let mut dx = to_x - from_x;
    let mut dy = to_y - from_y;
    if dx > 1.0 {
        dx -= 2.0;
    } else if dx < -1.0 {
        dx += 2.0;
    }
    if dy > 1.0 {
        dy -= 2.0;
    } else if dy < -1.0 {
        dy += 2.0;
    }
    (dx, dy)
}

pub(super) fn pointer_radial_profile(strength: f32, falloff: f32, core: f32) -> f32 {
    if strength >= 0.0 {
        // Gather and passive hover draw organisms near without collapsing
        // their membranes onto the pointer.
        0.110 * falloff - 0.200 * core
    } else {
        // A poke or Divide gesture is an unambiguous startle.
        0.260 * falloff
    }
}

pub(super) fn cell_coordinate(value: f32) -> usize {
    (((wrap(value) + 1.0) * 0.5 * GRID_SIDE as f32).floor() as usize).min(GRID_SIDE - 1)
}

pub(super) fn cell_index(x: f32, y: f32) -> usize {
    cell_coordinate(y) * GRID_SIDE + cell_coordinate(x)
}

pub(super) fn circular_centre(particles: &[Particle]) -> (f32, f32) {
    let count = particles.len() as f32;
    let (sin_x, cos_x, sin_y, cos_y) = particles.iter().fold(
        (0.0, 0.0, 0.0, 0.0),
        |(sin_x, cos_x, sin_y, cos_y), particle| {
            let angle_x = (particle.x + 1.0) * PI;
            let angle_y = (particle.y + 1.0) * PI;
            (
                sin_x + angle_x.sin(),
                cos_x + angle_x.cos(),
                sin_y + angle_y.sin(),
                cos_y + angle_y.cos(),
            )
        },
    );
    let x = (sin_x / count).atan2(cos_x / count) / PI - 1.0;
    let y = (sin_y / count).atan2(cos_y / count) / PI - 1.0;
    (wrap(x), wrap(y))
}

pub(super) fn reset(buffer: &mut Vec<f32>, count: usize) {
    buffer.clear();
    buffer.resize(count, 0.0);
}
