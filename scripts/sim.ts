import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const platform = process.platform;
const arch = process.arch;
const binName = platform === 'win32' ? 'evenhub-simulator.exe' : 'evenhub-simulator';
const binPath = resolve(
  process.cwd(),
  'node_modules',
  '@evenrealities',
  `sim-${platform}-${arch}`,
  'bin',
  binName
);

if (!existsSync(binPath)) {
  console.error(
    `[Jarvid] EvenHub simulator binary not found for ${platform}-${arch} at ${binPath}.\nRun 'bun install' to install the platform simulator binary.`
  );
  process.exit(1);
}

const env = { ...process.env };
if (platform === 'linux' && !env.WEBKIT_DISABLE_DMABUF_RENDERER) {
  env.WEBKIT_DISABLE_DMABUF_RENDERER = '1';
}

const proc = Bun.spawn([binPath, ...process.argv.slice(2)], {
  stdout: 'inherit',
  stderr: 'inherit',
  stdin: 'inherit',
  env,
});

process.exit(await proc.exited);
