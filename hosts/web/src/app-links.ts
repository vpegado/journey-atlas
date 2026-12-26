// The two files that let iOS and Android open this site's journey addresses in an app: Universal Links
// and App Links. Each system fetches its file to check that the site and the app belong together.
// See "Opening journeys in the apps" in README.md.
import type { IncomingMessage, ServerResponse } from 'node:http';

export interface AppLinks {
  /** The iOS apps, each as `<team id>.<bundle id>`. */
  ios: string[];
  /** The Android app, and the SHA-256 fingerprints of the certificates it is signed with. */
  android: { package: string; fingerprints: string[] } | null;
}

const list = (text: string | undefined) => (text ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** The apps the environment names. Throws when a setting is not in the form the systems expect. */
export function appLinksFrom(env: Record<string, string | undefined>): AppLinks {
  const ios = list(env.IOS_APP_IDS);
  for (const id of ios) {
    if (!/^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/.test(id)) throw new Error(`IOS_APP_IDS: "${id}" must be a team id and a bundle id, such as ABCDE12345.com.example.app`);
  }
  const name = env.ANDROID_PACKAGE?.trim();
  const fingerprints = list(env.ANDROID_CERT_FINGERPRINTS).map((f) => f.toUpperCase());
  if (Boolean(name) !== fingerprints.length > 0) throw new Error('ANDROID_PACKAGE and ANDROID_CERT_FINGERPRINTS go together');
  for (const f of fingerprints) {
    if (!/^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/.test(f)) throw new Error(`ANDROID_CERT_FINGERPRINTS: "${f}" must be a SHA-256 fingerprint: 32 pairs of hexadecimal digits with colons between`);
  }
  return { ios, android: name ? { package: name, fingerprints } : null };
}

// An address is /{journey path}/{instance}/{stage}, or without the stage where the step has none, and
// an instance's id is 16 characters. In Apple's patterns `?` is one character and `*` any number.
const ID = '?'.repeat(16);

function files({ ios, android }: AppLinks): Map<string, string> {
  const out = new Map<string, string>();
  if (ios.length) {
    const components = [
      ...['/journeys/*', '/inspector/*', '/assets/*'].map((path) => ({ '/': path, exclude: true })),
      { '/': `/?*/${ID}` },
      { '/': `/?*/${ID}/*` },
    ];
    out.set('/.well-known/apple-app-site-association', JSON.stringify({ applinks: { details: [{ appIDs: ios, components }] } }));
  }
  if (android) {
    // Which addresses the Android app opens is in its own manifest.
    out.set('/.well-known/assetlinks.json', JSON.stringify([{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: { namespace: 'android_app', package_name: android.package, sha256_cert_fingerprints: android.fingerprints },
    }]));
  }
  return out;
}

/** Answers a request for either file; false for any other, or for a file no app is set for. */
export function appLinkFiles(links: AppLinks): (req: IncomingMessage, res: ServerResponse) => boolean {
  const served = files(links);
  return (req, res) => {
    const body = served.get((req.url ?? '').split('?')[0]!);
    if (body === undefined || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'public, max-age=3600' });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };
}
