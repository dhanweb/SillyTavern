import fs from 'node:fs';
import path from 'node:path';

/** Batch only manifests and bounded public built-in HTML; never traverse third-party contents. */
export function extensionBootstrap(extensions, roots) {
    const manifests = Object.create(null);
    const templates = Object.create(null);
    let remaining = 512 * 1024;
    function readTemplates(directory, url, depth = 0) {
        if (depth > 3 || remaining <= 0) return;
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) readTemplates(file, `${url}/${entry.name}`, depth + 1);
            else if (entry.isFile() && entry.name.endsWith('.html')) {
                const size = fs.statSync(file).size;
                if (size > 128 * 1024 || size > remaining) continue;
                templates[`${url}/${entry.name}`] = fs.readFileSync(file, 'utf8');
                remaining -= size;
            }
        }
    }
    for (const extension of extensions) {
        const folder = extension.type === 'system' ? extension.name : extension.name.slice('third-party/'.length);
        const directory = path.join(roots[extension.type], folder);
        try {
            manifests[extension.name] = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
        } catch { /* Unusable manifests are omitted, matching normal manifest loading. */ }
        if (extension.type === 'system') {
            try { readTemplates(directory, `/scripts/extensions/${extension.name}`); } catch { /* Individual files can still be fetched normally. */ }
        }
    }
    return { extensions, manifests, templates };
}
