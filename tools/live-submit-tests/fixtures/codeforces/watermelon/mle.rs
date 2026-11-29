fn main() {
    let mut memory = vec![0_u8; 512 * 1024 * 1024];
    for index in (0..memory.len()).step_by(4096) {
        memory[index] = 1;
    }
    std::process::exit(memory[0] as i32);
}
