use std::io::{self, Read};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let weight: i32 = input.trim().parse().unwrap();
    println!("{}", if weight > 2 && weight % 2 == 0 { "YES" } else { "NO" });
}
