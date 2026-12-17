import assert from 'node:assert/strict';
import { candidatesForApiKey } from './provider-detection.mjs';

assert.deepEqual(candidatesForApiKey('sk-ant-example'), ['anthropic']);
assert.deepEqual(candidatesForApiKey('AIza-example'), ['gemini']);
assert.deepEqual(candidatesForApiKey('gsk_example'), ['groq']);
assert.deepEqual(candidatesForApiKey('sk-or-example'), ['openrouter']);
assert.deepEqual(candidatesForApiKey('pplx-example'), ['perplexity']);
assert.deepEqual(candidatesForApiKey('xai-example'), ['xai']);
assert.deepEqual(candidatesForApiKey('sk-generic-ambiguous'), [], 'generic keys must never be probed against multiple providers');
assert.deepEqual(candidatesForApiKey('unknown-key-format'), [], 'unknown key formats require explicit provider choice');
assert.deepEqual(candidatesForApiKey('sk-generic-ambiguous', 'https://api.example.org/v1'), ['custom']);
assert.deepEqual(candidatesForApiKey('', ''), []);
console.log('Provider detection tests passed: distinctive prefixes route only to one provider; ambiguous keys are never sent to unrelated vendors.');
