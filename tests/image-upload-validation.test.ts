import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { app } from '../api/index';
import {
  isAllowedImageUploadFile,
  compressImageFileToBase64,
  MAX_AVATAR_FILE_BYTES,
} from '../src/utils/imageUtils';
import { translateServerMessage } from '../src/utils/translations';
import viteConfigExport from '../vite.config';

const UA = 'Mozilla/5.0 FairShare-ImageValidationTest';

const INVALID_IMAGE_AR = 'يرجى اختيار صورة صالحة (JPEG, PNG, WebP, AVIF)';
const INVALID_IMAGE_EN = 'Please select a valid image file (JPEG, PNG, WebP, AVIF)';

function makeValidWebpUri(): string {
  const buf = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.from([0x10, 0x00, 0x00, 0x00]),
    Buffer.from('WEBP'),
    Buffer.from('VP8 '),
    Buffer.alloc(8),
  ]);
  return `data:image/webp;base64,${buf.toString('base64')}`;
}

function makeAvifUri(
  boxSize: number,
  majorBrand: string,
  compatibleBrands: string[] = []
): string {
  const header = Buffer.alloc(16);
  header.writeUInt32BE(boxSize >>> 0, 0);
  header.write('ftyp', 4, 4, 'ascii');
  header.write(majorBrand.padEnd(4, ' ').slice(0, 4), 8, 4, 'ascii');
  header.writeUInt32BE(0, 12);
  const compatBuf = Buffer.concat(
    compatibleBrands.map((b) => Buffer.from(b.padEnd(4, ' ').slice(0, 4), 'ascii'))
  );
  return `data:image/avif;base64,${Buffer.concat([header, compatBuf]).toString('base64')}`;
}

function makeValidPngUri(extraBytes = 0): string {
  const header = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  const buf = extraBytes > 0 ? Buffer.concat([header, Buffer.alloc(extraBytes, 0x2a)]) : header;
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function makeValidJpgUriWithJpgMime(): string {
  const buf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  return `data:image/jpg;base64,${buf.toString('base64')}`;
}

async function getBotToken(): Promise<string> {
  const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', UA);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await request(app)
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', UA)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(vr.status).toBe(200);
  return vr.body.token as string;
}

async function registerUser(
  tag: string,
  opts: { avatarImage?: string; lang?: 'ar' | 'en' } = {}
) {
  const rand = `${Math.floor(Math.random() * 1e6)}`;
  const username = `im${tag.slice(0, 6)}${rand}`.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 18);
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const req = request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', UA);
  if (opts.lang) req.set('x-lang', opts.lang);

  const payload: Record<string, any> = {
    name: `Img User ${tag}`,
    username,
    email,
    password,
    botToken,
  };
  if (opts.avatarImage !== undefined) payload.avatarImage = opts.avatarImage;
  const res = await req.send(payload);
  return { res, username, email, password };
}

describe('WebP / AVIF / Magic Bytes — Server API Tests', () => {
  let sharedUser: { id: string; token: string; username: string };

  beforeAll(async () => {
    const { res, username } = await registerUser('shared');
    expect(res.status).toBe(201);
    sharedUser = {
      id: res.body.user.id,
      token: res.body.token,
      username,
    };
  }, 30000);

  test('register-init accepts valid WebP and preserves format', async () => {
    const webp = makeValidWebpUri();
    const { res } = await registerUser('webp', { avatarImage: webp });
    expect([200, 201]).toContain(res.status);
    expect(res.body.user.avatarImage).toBe(webp);
  }, 20000);

  test('register-init accepts valid AVIF with major_brand=avif and compatible_brand=avif (mif1)', async () => {
    const avifMajor = makeAvifUri(0x14, 'avif', ['avif']);
    const r1 = await registerUser('avifmaj', { avatarImage: avifMajor });
    expect([200, 201]).toContain(r1.res.status);
    expect(r1.res.body.user.avatarImage).toMatch(/^data:image\/avif;base64,/);

    const avifMif1 = makeAvifUri(0x18, 'mif1', ['mif1', 'avif']);
    const r2 = await registerUser('avifmif', { avatarImage: avifMif1 });
    expect([200, 201]).toContain(r2.res.status);
    expect(r2.res.body.user.avatarImage).toMatch(/^data:image\/avif;base64,/);
  }, 30000);

  test('register-init normalizes data:image/jpg to data:image/jpeg', async () => {
    const jpg = makeValidJpgUriWithJpgMime();
    const { res } = await registerUser('jpgnorm', { avatarImage: jpg });
    expect([200, 201]).toContain(res.status);
    expect(res.body.user.avatarImage).toMatch(/^data:image\/jpeg;base64,/);
  }, 20000);

  test('register-init rejects forged magic bytes and SVG with exact AR and EN messages', async () => {
    const forgedWebp = `data:image/webp;base64,${Buffer.from('not-a-real-webp').toString('base64')}`;
    const svgUri = `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`;

    const arForged = await registerUser('arforged', { avatarImage: forgedWebp, lang: 'ar' });
    expect(arForged.res.status).toBe(400);
    expect(arForged.res.body.error).toBe(INVALID_IMAGE_AR);

    const enForged = await registerUser('enforged', { avatarImage: forgedWebp, lang: 'en' });
    expect(enForged.res.status).toBe(400);
    expect(enForged.res.body.error).toBe(INVALID_IMAGE_EN);

    const arSvg = await registerUser('arsvg', { avatarImage: svgUri, lang: 'ar' });
    expect(arSvg.res.status).toBe(400);
    expect(arSvg.res.body.error).toBe(INVALID_IMAGE_AR);

    const enSvg = await registerUser('ensvg', { avatarImage: svgUri, lang: 'en' });
    expect(enSvg.res.status).toBe(400);
    expect(enSvg.res.body.error).toBe(INVALID_IMAGE_EN);
  }, 40000);

  test('register-init accepts valid PNG between 1MB and 2MB (verifying 5MB body limit, not 413)', async () => {
    const largePng = makeValidPngUri(1_400_000);
    const { res } = await registerUser('bigpng', { avatarImage: largePng });
    expect(res.status).not.toBe(413);
    expect([200, 201]).toContain(res.status);
    expect(res.body.user.avatarImage).toMatch(/^data:image\/png;base64,/);
  }, 20000);

  test('AVIF critical boxSize boundary rules on /api/auth/update-profile', async () => {
    // boxSize = 0 (extends to end of buffer) with compatible_brand = avif -> 200
    const boxSizeZero = makeAvifUri(0, 'mif1', ['mif1', 'avif']);
    const r0 = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .send({ userId: sharedUser.id, avatarImage: boxSizeZero });
    expect(r0.status).toBe(200);
    expect(r0.body.user.avatarImage).toMatch(/^data:image\/avif;base64,/);

    // major_brand = 'avis' -> 200
    const avisMajor = makeAvifUri(0x14, 'avis', ['avis']);
    const rAvis = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .send({ userId: sharedUser.id, avatarImage: avisMajor });
    expect(rAvis.status).toBe(200);
    expect(rAvis.body.user.avatarImage).toMatch(/^data:image\/avif;base64,/);

    // boxSize = 1 (unsupported largesize) -> 400
    const boxSizeOne = makeAvifUri(1, 'avif', ['avif']);
    const r1 = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .send({ userId: sharedUser.id, avatarImage: boxSizeOne });
    expect(r1.status).toBe(400);

    // boxSize < 12 (8 and 11) -> 400
    for (const smallBox of [8, 11]) {
      const rSmall = await request(app)
        .post('/api/auth/update-profile')
        .set('Authorization', `Bearer ${sharedUser.token}`)
        .send({ userId: sharedUser.id, avatarImage: makeAvifUri(smallBox, 'avif', ['avif']) });
      expect(rSmall.status).toBe(400);
    }

    // compatible_brand=avif outside declared boxSize -> 400
    const outsideBox = makeAvifUri(16, 'mif1', ['avif']);
    const rOut = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .send({ userId: sharedUser.id, avatarImage: outsideBox });
    expect(rOut.status).toBe(400);

    // Non-AVIF ftyp (mp42) -> 400
    const mp4 = makeAvifUri(20, 'mp42', ['isom']);
    const rMp4 = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .send({ userId: sharedUser.id, avatarImage: mp4 });
    expect(rMp4.status).toBe(400);
  });

  test('rejects empty or whitespace-only base64 payloads after comma', async () => {
    const emptyCases = [
      'data:image/png;base64,',
      'data:image/webp;base64,   ',
      'data:image/avif;base64,\t\n ',
      'data:image/jpeg;base64,====',
    ];
    for (const uri of emptyCases) {
      const res = await request(app)
        .post('/api/auth/update-profile')
        .set('Authorization', `Bearer ${sharedUser.token}`)
        .set('x-lang', 'en')
        .send({ userId: sharedUser.id, avatarImage: uri });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe(INVALID_IMAGE_EN);
    }
  });

  test('/api/sync/backup -> /api/sync/restore keeps valid WebP & AVIF avatars and drops forged avatar', async () => {
    const webp = makeValidWebpUri();
    const avif = makeAvifUri(0x18, 'mif1', ['mif1', 'avif']);
    const forged = `data:image/webp;base64,${Buffer.from('fake-webp-bytes').toString('base64')}`;

    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .send({
        userId: sharedUser.id,
        mode: 'ONLINE',
        walletCash: 100,
        currency: 'USD',
        contacts: [
          { id: 'c_webp', name: 'WebP Friend', avatarImage: webp },
          { id: 'c_avif', name: 'AVIF Friend', avatarImage: avif },
          { id: 'c_forged', name: 'Forged Friend', avatarImage: forged },
        ],
        transactions: [],
      });
    expect(backupRes.status).toBe(200);

    const restoreRes = await request(app)
      .get(`/api/sync/restore?userId=${encodeURIComponent(sharedUser.id)}&mode=ONLINE`)
      .set('Authorization', `Bearer ${sharedUser.token}`);
    expect(restoreRes.status).toBe(200);

    const contacts = restoreRes.body.contacts as Array<{ id: string; avatarImage?: string }>;
    expect(contacts.find((c) => c.id === 'c_webp')?.avatarImage).toBe(webp);
    expect(contacts.find((c) => c.id === 'c_avif')?.avatarImage).toBe(avif);
    const forgedSaved = contacts.find((c) => c.id === 'c_forged');
    expect(forgedSaved).toBeTruthy();
    expect(forgedSaved?.avatarImage).toBeUndefined();
  });

  test('server AR & EN invalid-image error strings match src/utils/translations.ts', async () => {
    const translationsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/utils/translations.ts'),
      'utf8'
    );
    expect(translationsSrc).toContain(`'${INVALID_IMAGE_AR}': '${INVALID_IMAGE_EN}'`);
    expect(translateServerMessage(INVALID_IMAGE_AR, 'en')).toBe(INVALID_IMAGE_EN);
    expect(translateServerMessage(INVALID_IMAGE_AR, 'ar')).toBe(INVALID_IMAGE_AR);

    const resAr = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .set('x-lang', 'ar')
      .send({ userId: sharedUser.id, avatarImage: 'data:text/html;base64,PGgxPmg8L2gxPg==' });
    expect(resAr.status).toBe(400);
    expect(resAr.body.error).toBe(INVALID_IMAGE_AR);

    const resEn = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${sharedUser.token}`)
      .set('x-lang', 'en')
      .send({ userId: sharedUser.id, avatarImage: 'data:text/html;base64,PGgxPmg8L2gxPg==' });
    expect(resEn.status).toBe(400);
    expect(resEn.body.error).toBe(INVALID_IMAGE_EN);
  });
});

describe('imageUtils — Compression & File Allowlist Unit Tests', () => {
  const origWin = (globalThis as any).window;
  const origDoc = (globalThis as any).document;
  const origFileReader = (globalThis as any).FileReader;

  afterEach(() => {
    (globalThis as any).window = origWin;
    (globalThis as any).document = origDoc;
    (globalThis as any).FileReader = origFileReader;
  });

  function setupCanvasMocks(opts: {
    width: number;
    height: number;
    responses: Partial<Record<'image/avif' | 'image/webp' | 'image/jpeg', string>>;
  }) {
    const canvases: Array<{ width: number; height: number; fillRects: string[] }> = [];

    class MockFileReader {
      result: string | null = null;
      onload: ((ev: any) => void) | null = null;
      onerror: (() => void) | null = null;
      readAsDataURL() {
        this.result = 'data:image/png;base64,iVBORw0KGgo=';
        this.onload?.({ target: { result: this.result } });
      }
    }

    class MockImage {
      width = opts.width;
      height = opts.height;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    }

    (globalThis as any).FileReader = MockFileReader;
    (globalThis as any).window = { ...(origWin || {}), Image: MockImage };
    (globalThis as any).document = {
      ...(origDoc || {}),
      createElement: (tag: string) => {
        if (tag !== 'canvas') return {};
        const tracker = { width: 0, height: 0, fillRects: [] as string[] };
        canvases.push(tracker);
        const ctx = {
          fillStyle: '',
          fillRect: () => {
            tracker.fillRects.push(String(ctx.fillStyle));
          },
          drawImage: () => {},
        };
        return {
          get width() {
            return tracker.width;
          },
          set width(v: number) {
            tracker.width = v;
          },
          get height() {
            return tracker.height;
          },
          set height(v: number) {
            tracker.height = v;
          },
          getContext: () => ctx,
          toDataURL: (mime: string) =>
            (opts.responses as Record<string, string>)[mime] ??
            'data:image/png;base64,SILENT_PNG_FALLBACK',
        };
      },
    };

    return canvases;
  }

  test('MAX_AVATAR_FILE_BYTES is 10MB', () => {
    expect(MAX_AVATAR_FILE_BYTES).toBe(10 * 1024 * 1024);
  });

  test('isAllowedImageUploadFile allows GIF and prioritizes MIME over file extension', () => {
    expect(isAllowedImageUploadFile({ type: 'image/gif', name: 'anim.gif' })).toBe(true);
    expect(isAllowedImageUploadFile({ type: '', name: 'anim.gif' })).toBe(true);
    expect(isAllowedImageUploadFile({ type: 'image/svg+xml', name: 'disguised.png' })).toBe(false);
    expect(isAllowedImageUploadFile({ type: 'text/html', name: 'evil.webp' })).toBe(false);
    expect(isAllowedImageUploadFile({ type: 'text/plain', name: 'fake.avif' })).toBe(false);
  });

  test('rejects empty toDataURL output (data:image/avif;base64,) so it never wins as smallest', async () => {
    setupCanvasMocks({
      width: 100,
      height: 100,
      responses: {
        'image/avif': 'data:image/avif;base64,',
        'image/webp': 'data:image/webp;base64,VALID_WEBP_BYTES',
        'image/jpeg': 'data:image/jpeg;base64,MUCH_BIGGER_JPEG_BYTES_PAYLOAD',
      },
    });
    const out = await compressImageFileToBase64({ type: 'image/png', name: 'a.png' } as File);
    expect(out).toBe('data:image/webp;base64,VALID_WEBP_BYTES');
  });

  test('rejects zero, negative, or non-finite dimensions with IMAGE_DECODE_ERROR', async () => {
    for (const [w, h] of [
      [0, 100],
      [100, 0],
      [-50, 100],
      [100, -1],
      [NaN, 100],
      [100, Infinity],
    ]) {
      setupCanvasMocks({
        width: w,
        height: h,
        responses: { 'image/webp': 'data:image/webp;base64,OK' },
      });
      await expect(
        compressImageFileToBase64({ type: 'image/png', name: 'bad.png' } as File)
      ).rejects.toThrow('IMAGE_DECODE_ERROR');
    }
  });

  test('throws CANVAS_UNAVAILABLE when all toDataURL formats silently fall back to PNG', async () => {
    setupCanvasMocks({
      width: 200,
      height: 200,
      responses: {
        'image/avif': 'data:image/png;base64,SILENT1',
        'image/webp': 'data:image/png;base64,SILENT2',
        'image/jpeg': 'data:image/png;base64,SILENT3',
      },
    });
    await expect(
      compressImageFileToBase64({ type: 'image/png', name: 'allfail.png' } as File)
    ).rejects.toThrow('CANVAS_UNAVAILABLE');
  });

  test('proportionally scales landscape and portrait images to fit maxDim', async () => {
    const landscapeCanvases = setupCanvasMocks({
      width: 800,
      height: 400,
      responses: { 'image/webp': 'data:image/webp;base64,LAND' },
    });
    await compressImageFileToBase64({ type: 'image/png', name: 'land.png' } as File, 200, 0.8);
    expect(landscapeCanvases[0].width).toBe(200);
    expect(landscapeCanvases[0].height).toBe(100);
    expect(landscapeCanvases[0].fillRects).toEqual([]);
    expect(landscapeCanvases[1].fillRects).toEqual(['#FFFFFF']);

    const portraitCanvases = setupCanvasMocks({
      width: 300,
      height: 600,
      responses: { 'image/webp': 'data:image/webp;base64,PORT' },
    });
    await compressImageFileToBase64({ type: 'image/png', name: 'port.png' } as File, 200, 0.8);
    expect(portraitCanvases[0].width).toBe(100);
    expect(portraitCanvases[0].height).toBe(200);

    const panoCanvases = setupCanvasMocks({
      width: 10000,
      height: 1,
      responses: { 'image/webp': 'data:image/webp;base64,PANO' },
    });
    await compressImageFileToBase64({ type: 'image/png', name: 'pano.png' } as File, 200, 0.8);
    expect(panoCanvases[0].width).toBe(200);
    expect(panoCanvases[0].height).toBe(1);
  });
});

describe('Build, PWA Workbox, CSP & Component <img> Performance Checks', () => {
  test('vite.config.ts Workbox globPatterns includes webp and avif', () => {
    const cfg =
      typeof viteConfigExport === 'function'
        ? viteConfigExport({ command: 'build', mode: 'production' })
        : viteConfigExport;
    const rawVite = fs.readFileSync(path.join(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(rawVite).toMatch(/globPatterns:\s*\[[^\]]*webp[^\]]*\]/);
    expect(rawVite).toMatch(/globPatterns:\s*\[[^\]]*avif[^\]]*\]/);
    expect(cfg).toBeTruthy();
  });

  test('CSP headers in vercel.json and api/index.ts allow img-src self/data/blob/https', () => {
    const vercelCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8'));
    const headersList = vercelCfg.headers[0].headers as Array<{ key: string; value: string }>;
    const vercelCsp = headersList.find((h) => h.key === 'Content-Security-Policy')?.value || '';
    expect(vercelCsp).toContain("img-src 'self' data: blob: https:");

    const apiIndexSrc = fs.readFileSync(path.join(process.cwd(), 'api/index.ts'), 'utf8');
    const matches = apiIndexSrc.match(/img-src 'self' data: blob: https:/g) || [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  test('avatar <img> tags have decoding="async" and list/banner <img> tags have loading="lazy"', () => {
    const componentsDir = path.join(process.cwd(), 'src/components');
    const files = fs.readdirSync(componentsDir).filter((f) => f.endsWith('.tsx'));
    const lazyRequired = new Set([
      'ContactCardList.tsx',
      'ArchiveView.tsx',
      'FriendRequestsModal.tsx',
      'QuickInputModal.tsx',
      'PendingOnlineBanner.tsx',
      'UnifiedExpensesAndGroups.tsx',
    ]);

    for (const file of files) {
      if (file === 'AntiBotChallenge.tsx') continue; // SVG challenge excluded
      const src = fs.readFileSync(path.join(componentsDir, file), 'utf8');
      const imgTags = src.match(/<img\b[\s\S]*?\/>/g) || [];
      for (const tag of imgTags) {
        expect({ file, tag, hasAsync: /decoding="async"/.test(tag) }).toEqual({
          file,
          tag,
          hasAsync: true,
        });
        if (lazyRequired.has(file)) {
          expect({ file, tag, hasLazy: /loading="lazy"/.test(tag) }).toEqual({
            file,
            tag,
            hasLazy: true,
          });
        }
      }
    }

    // AccountSecurityView saved-accounts list img also has loading="lazy"
    const accSecSrc = fs.readFileSync(path.join(componentsDir, 'AccountSecurityView.tsx'), 'utf8');
    const accImgs = accSecSrc.match(/<img\b[\s\S]*?\/>/g) || [];
    expect(accImgs.some((t) => /loading="lazy"/.test(t))).toBe(true);
  });

  test('AddContactModal, EditContactModal, and AccountSecurityView use consistent AR/EN error copy and handle CANVAS_UNAVAILABLE', () => {
    const componentsDir = path.join(process.cwd(), 'src/components');
    for (const file of ['AddContactModal.tsx', 'EditContactModal.tsx', 'AccountSecurityView.tsx']) {
      const src = fs.readFileSync(path.join(componentsDir, file), 'utf8');
      expect(src).toContain(INVALID_IMAGE_AR);
      expect(src).toContain(INVALID_IMAGE_EN);
      expect(src).not.toContain('يرجى اختيار ملف صورة صالح');
    }
    const accSrc = fs.readFileSync(path.join(componentsDir, 'AccountSecurityView.tsx'), 'utf8');
    expect(accSrc).toContain("msg === 'IMAGE_DECODE_ERROR' || msg === 'CANVAS_UNAVAILABLE'");
    expect(accSrc).toContain('const savedAvatar = res.user?.avatarImage ?? compressed;');
  });
});
