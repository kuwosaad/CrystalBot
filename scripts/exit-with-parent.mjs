// Preloaded into Vitest and its workers so a killed parent never leaves them running.
const parent = process.ppid;
const kill = process.kill.bind(process); // Tests may mock process.kill.
setInterval(() => { if (process.ppid !== parent) kill(process.pid, "SIGKILL"); }, 1000).unref();
