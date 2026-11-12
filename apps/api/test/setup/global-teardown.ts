export default async function globalTeardown() {
  const child = (globalThis as any).__DB_PROCESS__;
  if (child && !child.killed) child.kill();
}
