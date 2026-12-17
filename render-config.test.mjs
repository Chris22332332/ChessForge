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
assert.match(blueprint, /plan:\s*0\.5c-512mb/, 'Render must use a current supported paid compute plan ID');
assert.doesNotMatch(blueprint, /plan:\s*starter\b/, 'Render must not use the retired legacy plan label');
assert.match(blueprint, /region:\s*ohio/, 'Render deployment region is set for the Midwest');
assert.match(blueprint, /numInstances:\s*1\b/, 'single instance is required by the local in-process room store and disk');
assert.match(blueprint, /buildCommand:\s*npm test/, 'Render runs tests before serving the app');
assert.match(blueprint, /startCommand:\s*npm start/, 'Render starts the production server');
assert.match(blueprint, /healthCheckPath:\s*\/api\/online\/health/, 'Render checks the real online service health route');
assert.match(blueprint, /autoDeployTrigger:\s*checksPass/, 'automatic deploys wait for successful GitHub checks');
assert.match(blueprint, /mountPath:\s*\/var\/data/, 'persistent storage is mounted where the server writes accounts and game state');
assert.match(blueprint, /sizeGB:\s*1\b/, 'persistent disk size is defined');
assert.match(blueprint, /CHESSFORGE_DATA_DIR[\s\S]*?value:\s*\/var\/data/, 'the server data directory uses the persistent disk');
assert.match(blueprint, new RegExp(`value:\\s*${nodeVersion.replaceAll('.', '\\.')}`), 'Render Node version matches the pinned version');
assert.match(workflow, new RegExp(`node-version:\\s*${nodeVersion.replaceAll('.', '\\.')}`), 'GitHub CI uses the same pinned Node version');
assert.ok(packageJson.engines.node.includes('22') && packageJson.engines.node.includes('27'), 'package supports the documented Node runtime range');
assert.match(readme, new RegExp(nodeVersion.replaceAll('.', '\\.')), 'README documents the pinned runtime');

console.log('Render configuration tests passed: supported plan ID, region, single instance, paid persistent disk, health check, CI-gated deploys, and consistent Node version.');
