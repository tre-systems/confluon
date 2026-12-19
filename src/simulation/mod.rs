mod dynamics;
mod metrics;
mod neighbours;
mod params;

use std::f32::consts::TAU;

use dynamics::{
    accumulate_pair_forces, apply_pointer_forces, apply_settle_forces, integrate_particles,
    update_energies_and_derivatives, PointerCommand,
};
use metrics::compute_metrics;
use neighbours::NeighbourScratch;
use params::{
    max_support, populate_colonies, wrap, Particle, SmallRng, DEFAULT_PARTICLES, FORMATION_STRIDE,
    MAX_DT, MAX_ECOLOGY, MAX_FORMATION_VOICES, MAX_PARTICLES, MAX_SPEED, METRIC_COUNT, MIN_ECOLOGY,
    MIN_PARTICLES, SNAPSHOT_STRIDE, SPECIES_COUNT,
};

#[derive(Debug)]
pub(crate) struct Simulation {
    seed: u32,
    initial_count: usize,
    particles: Vec<Particle>,
    rng: SmallRng,
    metrics: [f32; METRIC_COUNT],
    formations: Vec<f32>,
    previous_energy: f32,
    previous_activity: f32,
    ecology: f32,
    scratch: NeighbourScratch,
}

impl Simulation {
    pub(crate) fn new(seed: u32, particle_count: usize) -> Self {
        let initial_count = if particle_count == 0 {
            DEFAULT_PARTICLES
        } else {
            particle_count.clamp(MIN_PARTICLES, MAX_PARTICLES)
        };
        let mut simulation = Self {
            seed,
            initial_count,
            particles: Vec::with_capacity(MAX_PARTICLES),
            rng: SmallRng::new(seed),
            metrics: [0.0; METRIC_COUNT],
            formations: Vec::with_capacity(MAX_FORMATION_VOICES * FORMATION_STRIDE),
            previous_energy: 0.5,
            previous_activity: 0.0,
            ecology: 1.0,
            scratch: NeighbourScratch::default(),
        };
        simulation.reset(seed);
        simulation
    }

    pub(crate) fn reset(&mut self, seed: u32) {
        self.seed = seed;
        self.rng = SmallRng::new(seed);
        self.particles.clear();
        populate_colonies(&mut self.particles, self.initial_count, &mut self.rng);
        self.metrics = [0.0; METRIC_COUNT];
        self.previous_energy = 0.5;
        self.previous_activity = 0.0;
        self.measure_and_refresh();
    }

    pub(crate) fn step(
        &mut self,
        dt: f32,
        pointer_x: f32,
        pointer_y: f32,
        pointer_strength: f32,
        pointer_twist: f32,
        settle: bool,
    ) {
        if !dt.is_finite() || dt <= 0.0 || self.particles.is_empty() {
            return;
        }
        let dt = dt.min(MAX_DT);

        self.scratch.collect_pairs(&self.particles, max_support());
        self.scratch.accumulate(&self.particles);
        update_energies_and_derivatives(&mut self.particles, &mut self.scratch);
        accumulate_pair_forces(&self.particles, &mut self.scratch, self.ecology);
        apply_pointer_forces(
            &self.particles,
            &mut self.scratch.forces,
            PointerCommand {
                x: pointer_x,
                y: pointer_y,
                strength: pointer_strength,
                twist: pointer_twist,
            },
        );
        apply_settle_forces(&self.particles, &mut self.scratch.forces, settle);
        integrate_particles(&mut self.particles, &self.scratch.forces, dt);
        self.refresh_metrics();
    }

    pub(crate) fn spawn_at(&mut self, x: f32, y: f32, count: usize) {
        let available = MAX_PARTICLES.saturating_sub(self.particles.len());
        let spawn_count = count.min(available);
        if spawn_count == 0 || !x.is_finite() || !y.is_finite() {
            return;
        }
        let species = (self.rng.next_u32() as usize % SPECIES_COUNT) as u8;
        for _ in 0..spawn_count {
            let angle = self.rng.unit() * TAU;
            let radius = self.rng.unit().sqrt() * 0.05;
            self.particles.push(Particle {
                x: wrap(x + angle.cos() * radius),
                y: wrap(y + angle.sin() * radius),
                species,
                ..Particle::default()
            });
        }
        self.measure_and_refresh();
    }

    pub(crate) fn set_ecology(&mut self, ecology: f32) {
        if ecology.is_finite() {
            self.ecology = ecology.clamp(MIN_ECOLOGY, MAX_ECOLOGY);
        }
    }

    pub(crate) fn snapshot(&self) -> Vec<f32> {
        let mut values = Vec::with_capacity(self.particles.len() * SNAPSHOT_STRIDE);
        for particle in &self.particles {
            values.push(particle.x);
            values.push(particle.y);
            let energy = ((particle.energy + 1.0) * 0.5).clamp(0.0, 0.999);
            values.push(particle.species as f32 + energy);
            values.push((particle.speed / MAX_SPEED).clamp(0.0, 1.0));
        }
        values
    }

    pub(crate) fn metrics(&self) -> [f32; METRIC_COUNT] {
        self.metrics
    }

    /// Up to eight of the largest connected formations, each reported as
    /// `[x, y, size_share, species]`, ordered from largest to smallest. The
    /// list length is always a multiple of four.
    pub(crate) fn formations(&self) -> Vec<f32> {
        self.formations.clone()
    }

    pub(crate) fn particle_count(&self) -> usize {
        self.particles.len()
    }

    pub(crate) fn seed(&self) -> u32 {
        self.seed
    }

    fn measure_and_refresh(&mut self) {
        self.scratch.collect_pairs(&self.particles, max_support());
        self.scratch.accumulate(&self.particles);
        self.refresh_metrics();
    }

    fn refresh_metrics(&mut self) {
        let updated = compute_metrics(
            &self.particles,
            &mut self.scratch,
            &mut self.formations,
            self.previous_energy,
            self.previous_activity,
        );
        self.metrics = updated.metrics;
        self.previous_energy = updated.energy;
        self.previous_activity = updated.activity;
    }
}

#[cfg(test)]
mod tests;
