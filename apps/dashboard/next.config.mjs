/** @type {import('next').NextConfig} */
const nextConfig = {
  // @netted/shared ships prebuilt ESM in dist/, but transpiling it keeps Next happy
  // if it is ever consumed from source in a workspace build.
  transpilePackages: ['@netted/shared'],
};

export default nextConfig;
