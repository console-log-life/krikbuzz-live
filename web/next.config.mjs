/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // This folder, not the repository root: the server has its own lockfile one
  // level up, and without this Next picks that one and says so on every build.
  outputFileTracingRoot: import.meta.dirname,
  // One build worker: seven pages do not need a pool, and a pool is several
  // hundred megabytes of build memory for no gain at this size.
  experimental: { cpus: 1, workerThreads: false },
};

export default nextConfig;
