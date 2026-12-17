import assert from 'node:assert/strict';
import { isPublicIp, assertPublicEndpoint } from './network-safety.mjs';

for (const address of ['0.0.0.0','10.1.2.3','100.64.0.1','127.0.0.1','169.254.169.254','172.16.0.1','172.31.255.255','192.168.1.1','198.18.0.1','224.0.0.1','240.0.0.1','::','::1','fc00::1','fe80::1','ff02::1','::ffff:127.0.0.1']) {
  assert.equal(isPublicIp(address), false, `${address} must not be treated as a public address`);
}
for (const address of ['1.1.1.1','8.8.8.8','203.0.114.1','2001:4860:4860::8888']) {
  assert.equal(isPublicIp(address), true, `${address} is a public address`);
}
await assert.rejects(assertPublicEndpoint('http://127.0.0.1:11434/v1'), /Local and private-network/);
await assert.rejects(assertPublicEndpoint('https://169.254.169.254/latest/meta-data'), /Local and private-network/);
await assert.rejects(assertPublicEndpoint('https://service.internal/v1'), /Private or reserved hostnames/);
assert.equal(await assertPublicEndpoint('http://127.0.0.1:11434/v1', { allowLocal: true }), true, 'local Ollama is allowed for a development server');
console.log('Network safety tests passed: loopback, private, link-local, documentation, multicast, IPv4-mapped IPv6, reserved hosts, and local-development exception.');
