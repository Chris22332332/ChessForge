import dns from 'node:dns/promises';
import net from 'node:net';

const blockedHostSuffixes = ['.localhost', '.local', '.internal', '.test', '.invalid', '.example'];

function ipv4IsPublic(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 168)) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

export function isPublicIp(address) {
  const version = net.isIP(address);
  if (version === 4) return ipv4IsPublic(address);
  if (version !== 6) return false;
  const value = address.toLowerCase().split('%')[0];
  if (value === '::' || value === '::1') return false;
  if (value.startsWith('::ffff:')) {
    const tail = value.slice(7);
    if (tail.includes('.')) return ipv4IsPublic(tail);
    const groups = tail.split(':');
    if (groups.length === 2) {
      const high = Number.parseInt(groups[0], 16), low = Number.parseInt(groups[1], 16);
      if (Number.isFinite(high) && Number.isFinite(low)) {
        return ipv4IsPublic(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
      }
    }
    return false;
  }
  // Only globally assigned unicast IPv6 space (2000::/3) is allowed.
  if (!/^[23]/.test(value)) return false;
  if (value.startsWith('2001:db8:') || (value.startsWith('2001:0000:') || value.startsWith('2001:0:')) || value.startsWith('2001:2:')) return false;
  return true;
}

export async function assertPublicEndpoint(base, { allowLocal = false } = {}) {
  const url = new URL(base);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const localName = host === 'localhost' || host.endsWith('.localhost');
  const ipVersion = net.isIP(host);
  if (localName || (ipVersion && !isPublicIp(host))) {
    if (allowLocal && (localName || (ipVersion && (host === '::1' || host.startsWith('127.') || host === '0.0.0.0')))) return true;
    throw new Error('Local and private-network API endpoints are blocked on the hosted server. Use a public HTTPS API endpoint.');
  }
  if (blockedHostSuffixes.some(suffix => host.endsWith(suffix))) {
    throw new Error('Private or reserved hostnames cannot be used as AI endpoints.');
  }
  let addresses;
  try { addresses = await dns.lookup(host, { all: true, verbatim: true }); }
  catch { throw new Error('The custom AI host could not be resolved. Check the endpoint URL.'); }
  if (!addresses.length || addresses.some(record => !isPublicIp(record.address))) {
    throw new Error('The custom AI host must resolve only to public IP addresses.');
  }
  return true;
}
