use std::f32::consts::PI;

use super::neighbours::{find, union, NeighbourScratch};
use super::params::{
    circular_centre, torus_delta, wrap, Particle, FORMATION_DISTANCE, MAX_FORMATION_VOICES,
    METRIC_COUNT,
};

pub(super) struct MetricSnapshot {
    pub(super) metrics: [f32; METRIC_COUNT],
    pub(super) energy: f32,
    pub(super) activity: f32,
}

pub(super) fn compute_metrics(
    particles: &[Particle],
    scratch: &mut NeighbourScratch,
    formations_out: &mut Vec<f32>,
    previous_energy: f32,
    previous_activity: f32,
) -> MetricSnapshot {
    if particles.is_empty() {
        formations_out.clear();
        return MetricSnapshot {
            metrics: [0.0; METRIC_COUNT],
            energy: previous_energy,
            activity: previous_activity,
        };
    }

    let count = particles.len() as f32;
    let mean_energy = particles
        .iter()
        .map(|particle| particle.energy)
        .sum::<f32>()
        / count;
    let activity = (particles.iter().map(|particle| particle.speed).sum::<f32>() / count / 0.05)
        .clamp(0.0, 1.0);
    let energy = ((mean_energy + 1.0) * 0.5).clamp(0.0, 1.0);
    let density = (scratch.fields.iter().sum::<f32>() / count / 0.46).clamp(0.0, 1.0);
    let encounter_pressure =
        (scratch.encounters.iter().sum::<f32>() / count / 64.0).clamp(0.0, 1.0);

    let (centre_x, centre_y) = circular_centre(particles);
    let mut direction_x = 0.0;
    let mut direction_y = 0.0;
    let mut rotation = 0.0;
    let mut moving = 0.0;
    for particle in particles {
        if particle.speed <= 0.000_1 {
            continue;
        }
        let velocity_x = particle.vx / particle.speed;
        let velocity_y = particle.vy / particle.speed;
        direction_x += velocity_x;
        direction_y += velocity_y;
        moving += 1.0;
        let (radial_x, radial_y) = torus_delta(particle.x, particle.y, centre_x, centre_y);
        let radial_length = (radial_x * radial_x + radial_y * radial_y).sqrt();
        if radial_length > 0.000_1 {
            rotation += (radial_x * velocity_y - radial_y * velocity_x) / radial_length;
        }
    }
    let coherence = if moving > 0.0 {
        let directional = (direction_x * direction_x + direction_y * direction_y).sqrt() / moving;
        directional.max((rotation / moving).abs()).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let formations = measure_formations(particles, scratch, formations_out).clamp(1, 24) as f32;
    let transition = ((energy - previous_energy).abs() * 18.0
        + (activity - previous_activity).abs() * 2.6)
        .clamp(0.0, 1.0);

    MetricSnapshot {
        metrics: [
            energy,
            coherence,
            activity,
            density,
            formations,
            transition,
            encounter_pressure,
        ],
        energy,
        activity,
    }
}

/// Union-find over the already-collected pair list. Returns the number of
/// formations of at least four particles and records the largest ones with
/// their toroidal centroids for the audio layer.
fn measure_formations(
    particles: &[Particle],
    scratch: &mut NeighbourScratch,
    formations_out: &mut Vec<f32>,
) -> usize {
    let count = particles.len();
    scratch.parents.clear();
    scratch.parents.extend(0..count as u32);
    for pair in &scratch.pairs {
        if pair.distance > FORMATION_DISTANCE {
            continue;
        }
        let a = pair.a as usize;
        let b = pair.b as usize;
        if particles[a].species == particles[b].species {
            union(&mut scratch.parents, a, b);
        }
    }

    scratch.cluster_sizes.clear();
    scratch.cluster_sizes.resize(count, 0);
    for index in 0..count {
        let root = find(&mut scratch.parents, index);
        scratch.cluster_sizes[root] += 1;
    }

    scratch.roots.clear();
    scratch
        .roots
        .extend((0..count).filter(|&index| scratch.cluster_sizes[index] >= 4));
    scratch.roots.sort_by(|&a, &b| {
        scratch.cluster_sizes[b]
            .cmp(&scratch.cluster_sizes[a])
            .then(a.cmp(&b))
    });
    let formation_count = scratch.roots.len().max(1);

    scratch.roots.truncate(MAX_FORMATION_VOICES);
    // Toroidal centroids via circular means, accumulated in one pass.
    let mut sums = [[0.0_f32; 4]; MAX_FORMATION_VOICES];
    for (index, &particle) in particles.iter().enumerate() {
        let root = find(&mut scratch.parents, index);
        let Some(slot) = scratch
            .roots
            .iter()
            .position(|&candidate| candidate == root)
        else {
            continue;
        };
        let angle_x = (particle.x + 1.0) * PI;
        let angle_y = (particle.y + 1.0) * PI;
        sums[slot][0] += angle_x.sin();
        sums[slot][1] += angle_x.cos();
        sums[slot][2] += angle_y.sin();
        sums[slot][3] += angle_y.cos();
    }

    formations_out.clear();
    for (slot, &root) in scratch.roots.iter().enumerate() {
        let [sin_x, cos_x, sin_y, cos_y] = sums[slot];
        let size = scratch.cluster_sizes[root] as f32;
        let x = wrap(sin_x.atan2(cos_x) / PI - 1.0);
        let y = wrap(sin_y.atan2(cos_y) / PI - 1.0);
        formations_out.push(x);
        formations_out.push(y);
        formations_out.push(size / count as f32);
        formations_out.push(particles[root].species as f32);
    }

    formation_count
}
