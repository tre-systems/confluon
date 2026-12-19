use super::params::{
    cell_index, kernel_support, reset, sense_kernel, shell_kernel, torus_delta, Particle,
    CROSS_SENSE, GRID_SIDE, REPULSION_RADIUS, REPULSION_STRENGTH, SENSE_RADIUS, SPECIES,
};

/// One interacting particle pair, recorded once per step. `dx`/`dy` point from
/// particle `b` toward particle `a`, so `b`'s force uses the negated direction.
#[derive(Clone, Copy, Debug)]
pub(super) struct Pair {
    pub(super) a: u32,
    pub(super) b: u32,
    pub(super) dx: f32,
    pub(super) dy: f32,
    pub(super) distance: f32,
}

/// Reusable neighbour machinery: a flat counting-sort grid and the pair list
/// built from it. Buffers keep their capacity between steps so the hot loop
/// performs no allocation.
#[derive(Debug, Default)]
pub(super) struct NeighbourScratch {
    cell_starts: Vec<u32>,
    cell_cursor: Vec<u32>,
    cell_entries: Vec<u32>,
    pub(super) pairs: Vec<Pair>,
    pub(super) fields: Vec<f32>,
    pub(super) repulsion: Vec<f32>,
    pub(super) cross: Vec<f32>,
    pub(super) encounters: Vec<f32>,
    pub(super) growth_derivatives: Vec<f32>,
    pub(super) forces: Vec<(f32, f32)>,
    pub(super) parents: Vec<u32>,
    pub(super) cluster_sizes: Vec<u32>,
    pub(super) roots: Vec<usize>,
}

impl NeighbourScratch {
    /// Rebuild the grid and collect every unordered pair within `support`.
    pub(super) fn collect_pairs(&mut self, particles: &[Particle], support: f32) {
        let count = particles.len();
        let cells = GRID_SIDE * GRID_SIDE;
        self.cell_starts.clear();
        self.cell_starts.resize(cells + 1, 0);
        self.cell_entries.clear();
        self.cell_entries.resize(count, 0);

        for particle in particles {
            self.cell_starts[cell_index(particle.x, particle.y) + 1] += 1;
        }
        for cell in 0..cells {
            self.cell_starts[cell + 1] += self.cell_starts[cell];
        }
        self.cell_cursor.clear();
        self.cell_cursor.extend_from_slice(&self.cell_starts);
        for (index, particle) in particles.iter().enumerate() {
            let cell = cell_index(particle.x, particle.y);
            self.cell_entries[self.cell_cursor[cell] as usize] = index as u32;
            self.cell_cursor[cell] += 1;
        }

        self.pairs.clear();
        let support_sq = support * support;
        let side = GRID_SIDE as isize;
        // Half stencil: each unordered cell pair is visited exactly once on the
        // torus, and pairs inside a cell are taken with the triangular loop.
        const HALF_STENCIL: [(isize, isize); 4] = [(1, 0), (-1, 1), (0, 1), (1, 1)];
        for cell_y in 0..side {
            for cell_x in 0..side {
                let cell = (cell_y * side + cell_x) as usize;
                let start = self.cell_starts[cell] as usize;
                let end = self.cell_starts[cell + 1] as usize;
                for slot_a in start..end {
                    let a = self.cell_entries[slot_a];
                    let pa = particles[a as usize];
                    for slot_b in (slot_a + 1)..end {
                        let b = self.cell_entries[slot_b];
                        let pb = particles[b as usize];
                        push_pair(&mut self.pairs, a, b, pa, pb, support_sq);
                    }
                }
                for (offset_x, offset_y) in HALF_STENCIL {
                    let other_x = (cell_x + offset_x).rem_euclid(side);
                    let other_y = (cell_y + offset_y).rem_euclid(side);
                    let other = (other_y * side + other_x) as usize;
                    let other_start = self.cell_starts[other] as usize;
                    let other_end = self.cell_starts[other + 1] as usize;
                    for slot_a in start..end {
                        let a = self.cell_entries[slot_a];
                        let pa = particles[a as usize];
                        for slot_b in other_start..other_end {
                            let b = self.cell_entries[slot_b];
                            let pb = particles[b as usize];
                            push_pair(&mut self.pairs, a, b, pa, pb, support_sq);
                        }
                    }
                }
            }
        }
    }

    /// Accumulate per-particle fields and interaction energies from the pairs.
    pub(super) fn accumulate(&mut self, particles: &[Particle]) {
        let count = particles.len();
        reset(&mut self.fields, count);
        reset(&mut self.repulsion, count);
        reset(&mut self.cross, count);
        reset(&mut self.encounters, count);

        for pair in &self.pairs {
            let a = pair.a as usize;
            let b = pair.b as usize;
            let species_a = particles[a].species as usize;
            let species_b = particles[b].species as usize;
            let distance = pair.distance;
            if species_a == species_b {
                let species = SPECIES[species_a];
                if distance <= kernel_support(species) {
                    let value = shell_kernel(distance, species);
                    self.fields[a] += value;
                    self.fields[b] += value;
                }
            } else if distance <= SENSE_RADIUS {
                let sensed = sense_kernel(distance);
                self.cross[a] += CROSS_SENSE[species_a][species_b] * sensed;
                self.cross[b] += CROSS_SENSE[species_b][species_a] * sensed;
                self.encounters[a] += sensed;
                self.encounters[b] += sensed;
            }
            if distance < REPULSION_RADIUS {
                let overlap = 1.0 - distance / REPULSION_RADIUS;
                let value = REPULSION_STRENGTH * 0.5 * overlap * overlap;
                self.repulsion[a] += value;
                self.repulsion[b] += value;
            }
        }
    }
}

fn push_pair(pairs: &mut Vec<Pair>, a: u32, b: u32, pa: Particle, pb: Particle, support_sq: f32) {
    let (dx, dy) = torus_delta(pa.x, pa.y, pb.x, pb.y);
    let distance_sq = dx * dx + dy * dy;
    if distance_sq > support_sq {
        return;
    }
    pairs.push(Pair {
        a,
        b,
        dx,
        dy,
        distance: distance_sq.sqrt().max(0.000_1),
    });
}

pub(super) fn find(parents: &mut [u32], mut index: usize) -> usize {
    while parents[index] as usize != index {
        parents[index] = parents[parents[index] as usize];
        index = parents[index] as usize;
    }
    index
}

pub(super) fn union(parents: &mut [u32], a: usize, b: usize) {
    let root_a = find(parents, a);
    let root_b = find(parents, b);
    if root_a != root_b {
        parents[root_b] = root_a as u32;
    }
}
