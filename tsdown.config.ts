import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type TsdownPlugin } from 'tsdown';
import { portableRenderer } from './scripts/lib/portable-renderer.ts';
import { parseWorker } from './scripts/lib/parse-worker-bundle.ts';
import { mayImport, mayLoadRendererModule, zoneOf } from './scripts/import-zones.mjs';
import pkg from './package.json' with { type: 'json' };
import { sourceDigest } from './src/source-digest.ts';

const define = {
	__PACKAGE_VERSION__: JSON.stringify(pkg.version),
};

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'src');
// The one module that reads the digest token (see src/build-stamps.d.ts).
const STAMPED_MODULE = path.join(SRC, 'daemon', 'build-currency.ts');

// [LAW:one-source-of-truth] Bake the digest of the source tree being bundled
// into the bundle, so the daemon can ask "was I built from the source beside
// me?" by comparing digests (src/daemon/build-currency.ts) rather than
// mtimes. The stamp depends on the whole source tree, including files
// bundled by the browser entry. A static `define` would be evaluated once per watch session and
// stamp every rebuild with the first build's digest.
function sourceDigestPlugin(): TsdownPlugin {
    const marker = '__CANDYBAR_SOURCE_TREE_DIGEST__';
    let digest = '';
    return {
        name: 'cc-candybar:source-digest',
        buildStart() {
            digest = sourceDigest(SRC, file => this.addWatchFile(file));
        },
        transform(code, id) {
            if (id !== STAMPED_MODULE) return null;
            return code.replaceAll('__SOURCE_DIGEST__', JSON.stringify(marker));
        },
        // A page rebuild can reuse the CLI modules from Rolldown's cache.
        // Stamp the emitted chunk so this build always publishes its own digest.
        renderChunk(code) {
            return code.replaceAll(marker, digest);
        },
    };
}

export default defineConfig([{
	entry: ['src/index.ts'],
	format: 'esm',
	target: 'node18',
	platform: 'node',
	// A checkout can be serving the last build. The renderer publisher collects superseded modules.
	clean: false,
	minify: true,
	nodeProtocol: true,
	// Bundle all npm deps (rich-js etc.) into the output so the standalone
	// URL handler copy can run without node_modules.
	noExternal: [/./],
	define,
	plugins: [sourceDigestPlugin(), portableRenderer(ROOT, define), parseWorker(ROOT), {
		name: 'cc-candybar:one-staged-bundle',
		// [LAW:single-enforcer] Install stages dist/index.mjs as the one bundle
		// (src/install/index.ts), so a code chunk split beside it would be
		// missing from every installed runtime. A dynamic import or a module
		// shared with one splits a chunk; the build refuses it here.
		generateBundle(_options, bundle) {
			const split = Object.values(bundle).filter(
				(file) => file.type === 'chunk' && file.fileName !== 'index.mjs',
			);
			if (split.length > 0) {
				this.error(`The CLI bundle split ${split.map((file) => file.fileName).join(', ')} beside index.mjs, which install does not stage`);
			}
		},
	}, {
		name: 'cc-candybar:renderer-boundary',
		// [LAW:effects-at-boundaries] Only the renderer's graph is bounded in
		// this shared CLI bundle. Follow packages and dynamic imports as well.
		generateBundle() {
			const entry = path.join(SRC, 'renderer-process.ts');
			if (!this.getModuleInfo(entry)) {
				this.error('Cannot check the renderer boundary: renderer entry is missing');
			}
			const paths = new Map([[entry, [path.relative(ROOT, entry)]]]);
			for (const [module, chain] of paths) {
				const info = this.getModuleInfo(module);
				if (!info) {
					this.error(`Cannot check renderer import chain ${chain.join(' -> ')}: module information is missing`);
				}
				for (const id of [...info.importedIds, ...info.dynamicallyImportedIds]) {
					const label = path.isAbsolute(id) ? path.relative(ROOT, id) : id;
					const next = [...chain, label];
					if (!mayLoadRendererModule(id, module === entry)) {
						const facility = /^(?:node:)?fs(?:\/|$)/.test(id) ? 'the filesystem' : id.replace(/^node:/, '');
						this.error(`Renderer imports ${facility} through ${next.join(' -> ')}`);
					}
					if (paths.has(id)) continue;
					const projectModule = id.startsWith(ROOT + path.sep) && !label.split(path.sep).includes('node_modules');
					if (projectModule && !mayImport('renderer-process', zoneOf(label))) {
						this.error(`Renderer imports a host module through ${next.join(' -> ')}`);
					}
					paths.set(id, next);
				}
			}
		},
	}],
	// The attach launcher lane B restarts Claude Code under
	// (scripts/vendor-cc-extra.mjs), beside the bundle that runs it: an
	// install stages dist/cc-extra with dist/index.mjs.
	copy: [
        { from: 'vendor/cc-extra', to: 'dist', flatten: false },
        { from: ['src/window-app/index.html', 'src/window-app/panel.css', 'scripts/bar-web/rich-powerline.woff2', 'scripts/bar-web/FONT-LICENSE'], to: 'dist/bar-window' },
    ],
}, ...Object.entries({
    panel: 'src/window-app/panel.tsx',
    'terminal-engine': 'src/window-app/terminal-engine.ts',
}).map(([name, entry]) => ({
    entry: { [name]: entry },
    // JavaScriptCore needs the encoding fallback. A browser build assumes native codecs.
    platform: name === 'panel' ? 'browser' as const : 'neutral' as const,
    // The codec package's declarations import Node globals into the DOM project.
    inputOptions: name === 'panel' ? {} : {
        transform: { inject: { terminalEncoding: ['@exodus/bytes/encoding-lite.js', '*'] as [string, string] } },
    },
    target: 'safari15',
    format: 'iife' as const,
    outDir: 'dist/bar-window',
    outExtensions: () => ({ js: '.js' }),
    tsconfig: 'tsconfig.browser.json',
    clean: false,
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    deps: { alwaysBundle: [/.+/] },
    outputOptions: { entryFileNames: '[name].js' },
})), ...Object.entries({
	'attach-preload': 'src/attach-preload-exec.ts',
	'cc-extra/bun-supervisor': 'src/attach-bun-supervisor.ts',
}).map(([name, file]) => ({
	// Independent builds keep each staged entry self-contained.
	entry: { [name]: file },
	format: 'cjs' as const,
	target: 'node18',
	platform: 'node' as const,
	clean: false,
	minify: true,
	nodeProtocol: true,
	external: ['bun:ffi'],
	outExtensions: () => ({ js: '.cjs' }),
}))]);
