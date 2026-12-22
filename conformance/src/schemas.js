// The message schemas, taken from openapi.yaml so that they exist only once.

import { readFileSync } from 'node:fs';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';

export const openapi = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));

const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: 'dcb:/openapi', components: openapi.components });

/** Why `value` does not match the named schema; null if it does. */
export function mismatch(name, value) {
  const validate = ajv.getSchema(`dcb:/openapi#/components/schemas/${name}`);
  return validate(value) ? null : ajv.errorsText(validate.errors, { dataVar: name });
}
