import { createRequire } from 'node:module';
import type AdmZipType from 'adm-zip';
import type * as YamlType from 'js-yaml';
import type * as TomlType from 'smol-toml';

const lazyRequire = createRequire(import.meta.url);

let cachedAdmZip: typeof AdmZipType | null = null;
let cachedYaml: typeof YamlType | null = null;
let cachedToml: typeof TomlType | null = null;

export function getAdmZip(): typeof AdmZipType {
  if (!cachedAdmZip) {
    cachedAdmZip = lazyRequire('adm-zip') as typeof AdmZipType;
  }
  return cachedAdmZip;
}

export function getYaml(): typeof YamlType {
  if (!cachedYaml) {
    cachedYaml = lazyRequire('js-yaml') as typeof YamlType;
  }
  return cachedYaml;
}

export function getToml(): typeof TomlType {
  if (!cachedToml) {
    cachedToml = lazyRequire('smol-toml') as typeof TomlType;
  }
  return cachedToml;
}
