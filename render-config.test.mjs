import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const blueprint = read('render.yaml');
const packageJson = JSON.parse(read('package.json'));
const workflow = read('.github/workflows/tests.yml');
const readme = read('README.md');

// GitHub's browser-based \"Add files via upload\" flow can omit hidden files.
// Keep .node-version as a convenience for local tooling, but do not make the
// production build depend on it: Render also receives NODE_VERSION from
// render.yaml, and GitHub Actions pins the same version in its workflow.
const versionFile = path.join(root, '.node-version');
const versionFromFile = fs.existsSync(versionFile)
  ? fs.readFileSync(versionFile, 'utf8').trim()
  : '';
const versionFromBlueprint = blueprint.match(/- key:\s*NODE_VERSION\s*\n\s*value:\s*([^\s#]+)/)?.[1] || '';
const versionFromWorkflow = workflow.match(/node-version:\s*([^\s#]+)/)?.[1] || '';
const nodeVersion = versionFromFile || versionFromBlueprint || versionFromWorkflow || process.env.NODE_VERSION;
assert.ok(nodeVersion, 'Node version must be defined in .node-version, NODE_VERSION, render.yaml, or GitHub Actions.');

assert.match(blueprint, /type:\s*web/, 'Render must create a full web service');
assert.match(blueprint, /runtime:\s*node/, 'Render must use the Node runtime');
assert.match(blueprint, /plan:\s*free\b/, 'Render Blueprint must stay on the Free plan');
assert.doesNotMatch(blueprint, /plan:\s*(?:0\.5c-512mb|starter)\b/, 'Render Blueprint must not select a paid plan');
assert.match(blueprint, /region:\s*ohio/, 'Render deployment region is set for the Midwest');
assert.match(blueprint, /numInstances:\s*1\b/, 'single instance is required by the local in-process room store');
assert.match(blueprint, /buildCommand:\s*npm test/, 'Render runs tests before serving the app');
assert.match(blueprint, /startCommand:\s*npm start/, 'Render starts the production server');
assert.match(blueprint, /healthCheckPath:\s*\/api\/online\/health/, 'Render checks the real online service health route');
assert.match(blueprint, /autoDeployTrigger:\s*checksPass/, 'automatic deploys wait for successful GitHub checks');
assert.doesNotMatch(blueprint, /(?:^|\\n)\\s*disk:/, 'Free Blueprint must not attempt to attach a paid persistent disk');
assert.match(blueprint, /CHESSFORGE_DATA_DIR[\\s\\S]*?value:\\s*\\/tmp\\/chessforge-data/, 'the Free service writes to its writable temporary directory');
assert.match(readme, /Free Render storage is temporary/i, 'README warns that Free storage is temporary');
assert.match(blueprint, new RegExp(`value:\\s*${nodeVersion.replaceAll('.', '\\.')}`), 'Render Node version matches the pinned version');
assert.match(workflow, new RegExp(`node-version:\\s*${nodeVersion.replaceAll('.', '\\.')}`), 'GitHub CI uses the same pinned Node version');
assert.ok(packageJson.engines.node.includes('22') && packageJson.engines.node.includes('27'), 'package supports the documented Node runtime range');
assert.match(readme, new RegExp(nodeVersion.replaceAll('.', '\\.')), 'README documents the pinned runtime');

console.log('Render configuration tests passed: Free plan, single instance, writable temporary storage, health check, CI-gated deploys, and consistent Node version.');
