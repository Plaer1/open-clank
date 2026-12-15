// Build from clank-code: rustc --edition=2021 --target wasm32-unknown-unknown
// --crate-type=cdylib -C opt-level=3 -C panic=abort -C strip=symbols
// native/graph-interior/src/lib.rs -o static/js/copal/graphInteriorRenderer.wasm

const MAX_COMMANDS: usize = 2048;
const MAX_VERTICES: usize = 4096;
const MAX_INDICES: usize = 3 * MAX_VERTICES;

#[repr(C)]
#[derive(Clone, Copy)]
struct Primitive {
    kind: f32,
    x: f32,
    y: f32,
    a: f32,
    b: f32,
    width: f32,
    color: [f32; 4],
}

static mut INPUT: [Primitive; MAX_COMMANDS] = [Primitive {
    kind: 0.0,
    x: 0.0,
    y: 0.0,
    a: 0.0,
    b: 0.0,
    width: 0.0,
    color: [0.0; 4],
}; MAX_COMMANDS];

struct Mesh {
    vertices: [[f32; 6]; MAX_VERTICES],
    indices: [u16; MAX_INDICES],
    vertex_count: usize,
    index_count: usize,
}

static mut MESH: Mesh = Mesh {
    vertices: [[0.0; 6]; MAX_VERTICES],
    indices: [0; MAX_INDICES],
    vertex_count: 0,
    index_count: 0,
};

#[link(wasm_import_module = "graphics")]
extern "C" {
    fn submit(vertex_count: usize, index_count: usize);
}

impl Mesh {
    fn flush(&mut self) {
        if self.index_count != 0 {
            unsafe { submit(self.vertex_count, self.index_count) };
            self.vertex_count = 0;
            self.index_count = 0;
        }
    }

    fn reserve(&mut self, vertices: usize, indices: usize) -> u16 {
        if self.vertex_count + vertices > MAX_VERTICES || self.index_count + indices > MAX_INDICES {
            self.flush();
        }
        self.vertex_count as u16
    }

    fn vertex(&mut self, x: f32, y: f32, [r, g, b, a]: [f32; 4]) {
        self.vertices[self.vertex_count] = [x, y, r, g, b, a];
        self.vertex_count += 1;
    }

    fn triangle(&mut self, a: u16, b: u16, c: u16) {
        self.indices[self.index_count..self.index_count + 3].copy_from_slice(&[a, b, c]);
        self.index_count += 3;
    }

    fn quad(&mut self, points: [(f32, f32); 4], color: [f32; 4]) {
        let base = self.reserve(4, 6);
        for (x, y) in points {
            self.vertex(x, y, color);
        }
        self.triangle(base, base + 1, base + 2);
        self.triangle(base, base + 2, base + 3);
    }

    fn circle(&mut self, x: f32, y: f32, radius: f32, color: [f32; 4]) {
        let radius = radius.max(0.0);
        let segments = ((radius * 1.5).ceil() as usize + 8).clamp(8, 32);
        let base = self.reserve(segments + 2, segments * 3);
        self.vertex(x, y, color);
        let (step_y, step_x) = (std::f32::consts::TAU / segments as f32).sin_cos();
        let (mut dx, mut dy) = (radius, 0.0);
        self.vertex(x + dx, y, color);
        for _ in 1..segments {
            (dx, dy) = (dx * step_x - dy * step_y, dx * step_y + dy * step_x);
            self.vertex(x + dx, y + dy, color);
        }
        self.vertex(x + radius, y, color);
        for i in 0..segments as u16 {
            self.triangle(base, base + 1 + i, base + 2 + i);
        }
    }
}

#[no_mangle]
pub extern "C" fn input() -> *mut f32 {
    (&raw mut INPUT).cast()
}

#[no_mangle]
pub extern "C" fn vertices() -> *const f32 {
    unsafe { (&raw const MESH.vertices).cast() }
}

#[no_mangle]
pub extern "C" fn indices() -> *const u16 {
    unsafe { (&raw const MESH.indices).cast() }
}

#[no_mangle]
pub extern "C" fn render(count: usize) {
    // The browser owns a single instance per scene. Its submit callback reads
    // the mesh's fixed buffers synchronously, and never re-enters the instance.
    let input = unsafe { &*(&raw const INPUT) };
    let mesh = unsafe { &mut *(&raw mut MESH) };
    mesh.vertex_count = 0;
    mesh.index_count = 0;
    for &Primitive {
        kind,
        x,
        y,
        a,
        b,
        width,
        color,
    } in &input[..count.min(MAX_COMMANDS)]
    {
        match kind as u32 {
            0 => mesh.quad([(x, y), (x + a, y), (x + a, y + b), (x, y + b)], color),
            1 => {
                let (dx, dy) = (a - x, b - y);
                let length = (dx * dx + dy * dy).sqrt();
                let half = if length > 0.0 {
                    width * 0.5 / length
                } else {
                    0.0
                };
                let (nx, ny) = (-dy * half, dx * half);
                mesh.quad(
                    [
                        (x + nx, y + ny),
                        (a + nx, b + ny),
                        (a - nx, b - ny),
                        (x - nx, y - ny),
                    ],
                    color,
                );
            }
            2 => mesh.circle(x, y, a, color),
            _ => unreachable!(),
        }
    }
    mesh.flush();
}
