use std::collections::HashSet;

use super::neighbours::NeighbourScratch;
use super::params::{
    circular_centre, kernel_support, max_support, pointer_radial_profile, sense_kernel,
    shell_kernel, torus_delta, wrap, Particle, CROSS_SENSE, DEFAULT_PARTICLES, FORMATION_STRIDE,
    MAX_DT, MAX_ECOLOGY, MAX_FORMATION_VOICES, MAX_PARTICLES, MIN_ECOLOGY, MIN_PARTICLES,
    POINTER_CORE_RADIUS, POINTER_REACH, REPULSION_RADIUS, REPULSION_STRENGTH, SENSE_RADIUS,
    SNAPSHOT_STRIDE, SPECIES, SPECIES_COUNT,
};
use super::Simulation;

fn assert_simulation_eq(left: &Simulation, right: &Simulation) {
    assert_eq!(left.seed(), right.seed());
    assert_eq!(left.particle_count(), right.particle_count());
    assert_eq!(left.snapshot(), right.snapshot());
    assert_eq!(left.metrics(), right.metrics());
    assert_eq!(left.formations(), right.formations());
}

fn assert_snapshot_bounded(simulation: &Simulation) {
    let snapshot = simulation.snapshot();
    assert_eq!(
        snapshot.len(),
        simulation.particle_count() * SNAPSHOT_STRIDE
    );
    for record in snapshot.as_chunks::<SNAPSHOT_STRIDE>().0 {
        assert!(record.iter().all(|value| value.is_finite()));
        assert!((-1.0..=1.0).contains(&record[0]));
        assert!((-1.0..=1.0).contains(&record[1]));
        assert!((0.0..SPECIES_COUNT as f32).contains(&record[2]));
        assert!(record[2].floor() <= (SPECIES_COUNT - 1) as f32);
        assert!((0.0..=1.0).contains(&record[3]));
    }
}

fn assert_metrics_bounded(metrics: [f32; 7]) {
    assert!(metrics.iter().all(|value| value.is_finite()));
    for metric in &metrics[..4] {
        assert!((0.0..=1.0).contains(metric));
    }
    assert!((1.0..=24.0).contains(&metrics[4]));
    assert!((0.0..=1.0).contains(&metrics[5]));
    assert!((0.0..=1.0).contains(&metrics[6]));
}

#[test]
fn same_seed_reproduces_the_same_motion() {
    let mut left = Simulation::new(41, 96);
    let mut right = Simulation::new(41, 96);
    for _ in 0..40 {
        left.step(1.0 / 90.0, 0.0, 0.0, 0.0, 0.0, false);
        right.step(1.0 / 90.0, 0.0, 0.0, 0.0, 0.0, false);
    }
    assert_simulation_eq(&left, &right);
}

#[test]
fn multi_tick_scripted_performance_is_bit_deterministic() {
    fn play(seed: u32) -> Simulation {
        let mut sim = Simulation::new(seed, 180);
        for tick in 0..90 {
            match tick {
                10 => sim.set_ecology(1.45),
                20 => sim.spawn_at(0.95, -0.92, 30),
                45 => sim.set_ecology(0.45),
                60 => sim.spawn_at(-0.98, 0.97, 25),
                _ => {}
            }
            let (px, py, strength, twist, settle) = match tick {
                15..=25 => (0.25, -0.15, 1.0, 0.0, false),
                30..=40 => (-0.1, 0.3, 0.12, 1.18, false),
                50..=58 => (0.0, 0.0, -1.22, -0.08, false),
                65..=75 => (0.0, 0.0, 0.0, 0.0, true),
                _ => (0.0, 0.0, 0.0, 0.0, false),
            };
            sim.step(1.0 / 30.0, px, py, strength, twist, settle);
        }
        sim
    }

    let first = play(153_812_312);
    let second = play(153_812_312);
    assert_simulation_eq(&first, &second);
    assert_snapshot_bounded(&first);
    assert_metrics_bounded(first.metrics());

    let different = play(153_812_313);
    assert_ne!(first.snapshot(), different.snapshot());
}

#[test]
fn reset_reproduces_initial_and_stepped_state_exactly() {
    let mut sim = Simulation::new(424_242, 144);
    let initial_snapshot = sim.snapshot();
    let initial_metrics = sim.metrics();
    let initial_formations = sim.formations();

    sim.set_ecology(1.3);
    for tick in 0..30 {
        let strength = if tick % 5 == 0 { 0.8 } else { -0.4 };
        sim.step(1.0 / 30.0, 0.2, -0.1, strength, 0.2, tick > 20);
    }
    let after_first_run = (sim.snapshot(), sim.metrics(), sim.formations());

    sim.reset(424_242);
    assert_eq!(sim.snapshot(), initial_snapshot);
    assert_eq!(sim.metrics(), initial_metrics);
    assert_eq!(sim.formations(), initial_formations);

    for tick in 0..30 {
        let strength = if tick % 5 == 0 { 0.8 } else { -0.4 };
        sim.step(1.0 / 30.0, 0.2, -0.1, strength, 0.2, tick > 20);
    }
    assert_eq!(
        (sim.snapshot(), sim.metrics(), sim.formations()),
        after_first_run
    );

    sim.reset(7);
    let fresh = Simulation::new(7, 144);
    assert_eq!(sim.seed(), 7);
    assert_eq!(sim.snapshot(), fresh.snapshot());
    assert_eq!(sim.metrics(), fresh.metrics());
    assert_eq!(sim.formations(), fresh.formations());
}

#[test]
fn different_seeds_produce_different_states() {
    let left = Simulation::new(41, 96);
    let right = Simulation::new(42, 96);
    assert_ne!(left.snapshot(), right.snapshot());
}

#[test]
fn non_finite_step_values_do_not_poison_the_state() {
    let mut reference = Simulation::new(41, 96);
    let mut invalid_dt = Simulation::new(41, 96);
    invalid_dt.step(f32::NAN, 0.0, 0.0, 0.0, 0.0, false);
    invalid_dt.step(f32::INFINITY, 0.0, 0.0, 0.0, 0.0, false);
    invalid_dt.step(0.0, 0.0, 0.0, 0.0, 0.0, false);
    invalid_dt.step(-1.0 / 30.0, 0.0, 0.0, 0.0, 0.0, false);
    assert_simulation_eq(&invalid_dt, &reference);

    reference.step(1.0 / 90.0, 0.0, 0.0, 0.0, 0.0, false);
    invalid_dt.step(1.0 / 90.0, f32::NAN, 0.0, 1.0, 0.0, false);
    assert_simulation_eq(&invalid_dt, &reference);
}

#[test]
fn parameter_clamping_invariants_hold_for_dt_ecology_and_population() {
    let mut clamped_dt = Simulation::new(77, 120);
    let mut huge_dt = Simulation::new(77, 120);
    clamped_dt.step(MAX_DT, 0.1, -0.1, 0.5, 0.2, false);
    huge_dt.step(10.0, 0.1, -0.1, 0.5, 0.2, false);
    assert_simulation_eq(&clamped_dt, &huge_dt);

    let mut min_eco = Simulation::new(77, 120);
    let mut below_eco = Simulation::new(77, 120);
    min_eco.set_ecology(MIN_ECOLOGY);
    below_eco.set_ecology(-5.0);
    let mut max_eco = Simulation::new(77, 120);
    let mut above_eco = Simulation::new(77, 120);
    max_eco.set_ecology(MAX_ECOLOGY);
    above_eco.set_ecology(99.0);
    for _ in 0..15 {
        min_eco.step(1.0 / 30.0, 0.0, 0.0, 0.0, 0.0, false);
        below_eco.step(1.0 / 30.0, 0.0, 0.0, 0.0, 0.0, false);
        max_eco.step(1.0 / 30.0, 0.0, 0.0, 0.0, 0.0, false);
        above_eco.step(1.0 / 30.0, 0.0, 0.0, 0.0, 0.0, false);
    }
    assert_simulation_eq(&min_eco, &below_eco);
    assert_simulation_eq(&max_eco, &above_eco);

    assert_eq!(Simulation::new(41, 0).particle_count(), DEFAULT_PARTICLES);
    assert_eq!(Simulation::new(41, 1).particle_count(), MIN_PARTICLES);
    assert_eq!(
        Simulation::new(41, MAX_PARTICLES + 500).particle_count(),
        MAX_PARTICLES
    );
}

#[test]
fn non_finite_ecology_is_ignored() {
    let mut reference = Simulation::new(51, 144);
    let mut invalid = Simulation::new(51, 144);
    invalid.set_ecology(f32::NAN);
    invalid.set_ecology(f32::INFINITY);
    invalid.set_ecology(f32::NEG_INFINITY);
    for _ in 0..20 {
        reference.step(1.0 / 60.0, 0.0, 0.0, 0.0, 0.0, false);
        invalid.step(1.0 / 60.0, 0.0, 0.0, 0.0, 0.0, false);
    }
    assert_eq!(invalid.snapshot(), reference.snapshot());
}

#[test]
fn rejected_spawns_are_deterministic_no_ops() {
    let mut reference = Simulation::new(12, 72);
    let mut rejected = Simulation::new(12, 72);
    rejected.spawn_at(0.0, 0.0, 0);
    rejected.spawn_at(f32::NAN, 0.0, 24);
    rejected.spawn_at(0.0, f32::INFINITY, 24);

    reference.spawn_at(0.2, -0.1, 24);
    rejected.spawn_at(0.2, -0.1, 24);
    assert_simulation_eq(&rejected, &reference);
}

#[test]
fn zero_particle_count_uses_the_public_default() {
    let simulation = Simulation::new(41, 0);
    assert_eq!(simulation.particle_count(), DEFAULT_PARTICLES);
}

#[test]
fn long_runs_remain_finite_and_bounded() {
    let mut simulation = Simulation::new(7, 240);
    for _ in 0..600 {
        simulation.step(1.0 / 90.0, 0.2, -0.4, 0.0, 0.0, false);
    }
    assert_snapshot_bounded(&simulation);
    assert_metrics_bounded(simulation.metrics());
}

#[test]
fn extreme_forces_and_settle_preserve_energy_and_swarm_bounds() {
    let mut simulation = Simulation::new(314, 240);
    simulation.set_ecology(MAX_ECOLOGY);
    for tick in 0..120 {
        let (strength, twist, settle) = match tick % 40 {
            0..=9 => (8.0, 0.0, false),
            10..=19 => (-10.0, 4.0, false),
            20..=29 => (0.0, -6.0, false),
            _ => (2.0, 1.0, true),
        };
        simulation.step(MAX_DT, 0.99, -0.99, strength, twist, settle);
        assert_snapshot_bounded(&simulation);
        assert_metrics_bounded(simulation.metrics());
    }
}

#[test]
fn dense_default_field_remains_stable() {
    let mut simulation = Simulation::new(23, DEFAULT_PARTICLES);
    for _ in 0..180 {
        simulation.step(1.0 / 60.0, 0.0, 0.0, 0.0, 0.0, false);
    }
    let snapshot = simulation.snapshot();
    let occupied: HashSet<_> = snapshot
        .as_chunks::<SNAPSHOT_STRIDE>()
        .0
        .iter()
        .map(|record| {
            (
                (record[0] * 100.0).round() as i32,
                (record[1] * 100.0).round() as i32,
            )
        })
        .collect();
    assert_eq!(simulation.particle_count(), DEFAULT_PARTICLES);
    assert!(snapshot.iter().all(|value| value.is_finite()));
    assert!(occupied.len() >= 1_000);
}

#[test]
fn ordinary_motion_conserves_particle_count() {
    let mut simulation = Simulation::new(12, 80);
    for _ in 0..20 {
        simulation.step(1.0 / 60.0, 0.0, 0.0, 1.0, 0.0, false);
    }
    assert_eq!(simulation.particle_count(), 80);
}

#[test]
fn spawning_is_capped() {
    let mut simulation = Simulation::new(12, MAX_PARTICLES - 4);
    simulation.spawn_at(0.0, 0.0, 50);
    assert_eq!(simulation.particle_count(), MAX_PARTICLES);
}

#[test]
fn spawned_particles_form_one_population() {
    let mut simulation = Simulation::new(12, 72);
    let before = simulation.particle_count();
    simulation.spawn_at(0.0, 0.0, 24);
    let snapshot = simulation.snapshot();
    let species = snapshot[before * SNAPSHOT_STRIDE + 2].floor();
    assert!(snapshot[before * SNAPSHOT_STRIDE..]
        .as_chunks::<SNAPSHOT_STRIDE>()
        .0
        .iter()
        .all(|record| record[2].floor() == species));
}

#[test]
fn pointer_force_changes_the_trajectory() {
    let mut idle = Simulation::new(99, 64);
    let mut herded = Simulation::new(99, 64);
    for _ in 0..10 {
        idle.step(1.0 / 90.0, 0.6, -0.4, 0.0, 0.0, false);
        herded.step(1.0 / 90.0, 0.6, -0.4, 1.0, 0.0, false);
    }
    assert_ne!(idle.snapshot(), herded.snapshot());
}

#[test]
fn pointer_twist_creates_a_distinct_orbit() {
    let mut idle = Simulation::new(99, 64);
    let mut twisted = Simulation::new(99, 64);
    for _ in 0..10 {
        idle.step(1.0 / 90.0, 0.2, 0.1, 0.0, 0.0, false);
        twisted.step(1.0 / 90.0, 0.2, 0.1, 0.0, 1.0, false);
    }
    assert_ne!(idle.snapshot(), twisted.snapshot());
}

#[test]
fn gather_keeps_a_protected_inner_space() {
    let profile_at = |distance: f32| {
        pointer_radial_profile(
            1.0,
            (-distance * distance / POINTER_REACH.powi(2)).exp(),
            (-distance * distance / POINTER_CORE_RADIUS.powi(2)).exp(),
        )
    };
    let outer = profile_at(0.20);
    let inner = profile_at(0.02);

    assert!(outer > 0.0, "matter outside the core should approach");
    assert!(inner < 0.0, "matter inside the core should withdraw");
}

#[test]
fn ecology_setting_changes_cross_population_motion() {
    let mut calm = Simulation::new(51, 144);
    let mut volatile = Simulation::new(51, 144);
    calm.set_ecology(0.25);
    volatile.set_ecology(1.8);
    for _ in 0..20 {
        calm.step(1.0 / 60.0, 0.0, 0.0, 0.0, 0.0, false);
        volatile.step(1.0 / 60.0, 0.0, 0.0, 0.0, 0.0, false);
    }
    assert_ne!(calm.snapshot(), volatile.snapshot());
}

#[test]
fn metrics_have_documented_ranges() {
    let mut simulation = Simulation::new(5, 72);
    simulation.step(1.0 / 90.0, 0.0, 0.0, 0.0, 0.0, false);
    assert_metrics_bounded(simulation.metrics());
}

#[test]
fn initial_field_contains_all_populations() {
    let simulation = Simulation::new(5, 72);
    let mut present = [false; SPECIES_COUNT];
    for record in simulation.snapshot().as_chunks::<SNAPSHOT_STRIDE>().0 {
        present[record[2].floor() as usize] = true;
    }
    assert!(present.into_iter().all(|value| value));
}

#[test]
fn toroidal_wrap_delta_and_circular_centre_cross_seam() {
    assert!((wrap(1.25) - (-0.75)).abs() < 1e-6);
    assert!((wrap(-1.25) - 0.75).abs() < 1e-6);
    let (dx, dy) = torus_delta(0.95, -0.95, -0.95, 0.95);
    assert!((dx - (-0.1)).abs() < 1e-5);
    assert!((dy - 0.1).abs() < 1e-5);

    let particles = [
        Particle {
            x: -0.98,
            y: 0.98,
            ..Particle::default()
        },
        Particle {
            x: 0.98,
            y: -0.98,
            ..Particle::default()
        },
    ];
    let (cx, cy) = circular_centre(&particles);
    assert!(
        cx.abs() > 0.99,
        "expected wrapped x centre near seam, got {cx}"
    );
    assert!(
        cy.abs() > 0.99,
        "expected wrapped y centre near seam, got {cy}"
    );
}

#[test]
fn formations_report_positions_sizes_and_species() {
    let mut simulation = Simulation::new(23, DEFAULT_PARTICLES);
    for _ in 0..60 {
        simulation.step(1.0 / 60.0, 0.0, 0.0, 0.0, 0.0, false);
    }
    let formations = simulation.formations();
    assert!(!formations.is_empty());
    assert_eq!(formations.len() % FORMATION_STRIDE, 0);
    assert!(formations.len() <= MAX_FORMATION_VOICES * FORMATION_STRIDE);
    let mut previous_share = f32::INFINITY;
    for record in formations.as_chunks::<FORMATION_STRIDE>().0 {
        assert!((-1.0..=1.0).contains(&record[0]));
        assert!((-1.0..=1.0).contains(&record[1]));
        assert!(record[2] > 0.0 && record[2] <= 1.0);
        assert!(record[2] <= previous_share);
        previous_share = record[2];
        assert!((0.0..SPECIES_COUNT as f32).contains(&record[3]));
        assert_eq!(record[3], record[3].floor());
    }
}

#[test]
fn pair_interactions_match_brute_force() {
    // The grid/pair machinery must agree with a direct O(n^2) sweep across
    // field, repulsion, cross-population sensing, and encounter channels.
    let simulation = Simulation::new(17, 300);
    let particles = simulation.particles.clone();
    let mut scratch = NeighbourScratch::default();
    scratch.collect_pairs(&particles, max_support());
    scratch.accumulate(&particles);

    let support = max_support();
    for i in 0..particles.len() {
        let mut field = 0.0_f32;
        let mut repulsion = 0.0_f32;
        let mut cross = 0.0_f32;
        let mut encounters = 0.0_f32;
        let species_i = particles[i].species as usize;
        let species = SPECIES[species_i];
        for (j, other) in particles.iter().enumerate() {
            if i == j {
                continue;
            }
            let (dx, dy) = torus_delta(particles[i].x, particles[i].y, other.x, other.y);
            let distance = (dx * dx + dy * dy).sqrt();
            if distance > support {
                continue;
            }
            let species_j = other.species as usize;
            let clamped = distance.max(0.000_1);
            if species_j == species_i {
                if clamped <= kernel_support(species) {
                    field += shell_kernel(clamped, species);
                }
            } else if clamped <= SENSE_RADIUS {
                let sensed = sense_kernel(clamped);
                cross += CROSS_SENSE[species_i][species_j] * sensed;
                encounters += sensed;
            }
            if clamped < REPULSION_RADIUS {
                let overlap = 1.0 - clamped / REPULSION_RADIUS;
                repulsion += REPULSION_STRENGTH * 0.5 * overlap * overlap;
            }
        }
        assert!(
            (field - scratch.fields[i]).abs() < 0.001,
            "field mismatch at {i}: {field} vs {}",
            scratch.fields[i]
        );
        assert!(
            (repulsion - scratch.repulsion[i]).abs() < 0.001,
            "repulsion mismatch at {i}: {repulsion} vs {}",
            scratch.repulsion[i]
        );
        assert!(
            (cross - scratch.cross[i]).abs() < 0.001,
            "cross mismatch at {i}: {cross} vs {}",
            scratch.cross[i]
        );
        assert!(
            (encounters - scratch.encounters[i]).abs() < 0.01,
            "encounter mismatch at {i}"
        );
    }
}
