$env:RUSTUP_HOME = 'D:\Rust\rustup'
$env:CARGO_HOME = 'D:\Rust\cargo'
$env:PATH = 'D:\Rust\cargo\bin;D:\mingw\mingw64\bin;' + $env:PATH
Set-Location 'D:\Projects\Minecraft_Ai'
cargo run --release -- @args
