import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { analyzeJarCompatibility, inspectJarFile } from '../backend/src/services/jar-inspector.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcriu-jar-deps-'));

function fabricJar(mod: Record<string, unknown>, nested: Record<string, Buffer> = {}): Buffer {
  const z = new AdmZip();
  z.addFile('fabric.mod.json', Buffer.from(JSON.stringify(mod)));
  for (const [file, buf] of Object.entries(nested)) z.addFile(file, buf);
  return z.toBuffer();
}

function writeJar(name: string, buf: Buffer): string {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, buf);
  return p;
}

const check = (file: string, installed: string[] = []) =>
  analyzeJarCompatibility(inspectJarFile(file), 'fabric', '26.1.2', new Set(installed), []);

test('Fabric: mod nhúng sẵn thư viện (jar-in-jar, kiểu C2ME + c2me-base) không bị báo thiếu', () => {
  const innerLib = fabricJar({ id: 'c2me-base', version: '1', depends: { minecraft: '*' } });
  const deepest = fabricJar({ id: 'deep-lib', version: '1' });
  const innerWithNested = fabricJar({ id: 'mid-lib', version: '1', jars: [{ file: 'META-INF/jars/deep.jar' }] }, {
    'META-INF/jars/deep.jar': deepest,
  });
  const outer = fabricJar(
    {
      id: 'c2me',
      version: '1',
      depends: { minecraft: '>1.21', fabricloader: '>=0.18', java: '>=25', 'c2me-base': '*', 'deep-lib': '*', mixinextras: '*' },
      jars: [{ file: 'META-INF/jars/base.jar' }, { file: 'META-INF/jars/mid.jar' }],
    },
    { 'META-INF/jars/base.jar': innerLib, 'META-INF/jars/mid.jar': innerWithNested }
  );
  const file = writeJar('c2me.jar', outer);
  assert.deepEqual(inspectJarFile(file).dependencies, []);
  assert.equal(check(file).severity, 'ok');
});

test('Fabric: "provides" được tính, thiếu thật thì vẫn báo', () => {
  const lib = writeJar('lib.jar', fabricJar({ id: 'mylib', version: '1', provides: ['mylib-api'] }));
  const user = writeJar('user.jar', fabricJar({ id: 'user', version: '1', depends: { 'mylib-api': '*', 'cloth-config': '*' } }));
  const libMeta = inspectJarFile(lib);
  assert.ok(libMeta.providedIds?.includes('mylib-api'));
  const report = check(user, ['mylib', ...(libMeta.providedIds ?? [])]);
  assert.equal(report.severity, 'warn');
  assert.match(report.messages.join(' '), /cloth-config/);
  assert.doesNotMatch(report.messages.join(' '), /mylib-api/);
});

test('NeoForge: phụ thuộc loại optional/incompatible/discouraged và mixinextras không bị coi là bắt buộc', () => {
  const toml = `modLoader="javafml"
loaderVersion="[4,)"
license="MIT"
[[mods]]
modId="demo"
version="1.0"
[[dependencies.demo]]
modId="neoforge"
type="required"
[[dependencies.demo]]
modId="sodium"
type="incompatible"
[[dependencies.demo]]
modId="jei"
type="optional"
[[dependencies.demo]]
modId="mixinextras"
type="required"
[[dependencies.demo]]
modId="architectury"
type="required"
`;
  const z = new AdmZip();
  z.addFile('META-INF/neoforge.mods.toml', Buffer.from(toml));
  const file = writeJar('demo-neo.jar', z.toBuffer());
  assert.deepEqual(inspectJarFile(file).dependencies, ['architectury']);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
