/** Une connexion à Internet : l'adresse IPv4, ou le préfixe /56 en IPv6 (un abonné y dispose de milliards d'adresses). */
export function networkOf(ip) {
  if (!ip.includes(':')) return ip;
  const [head, tail] = ip.split('::').map((p) => p.split(':').filter(Boolean));
  const full = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return full.slice(0, 4).map((x) => x.padStart(4, '0')).join('').toLowerCase().slice(0, 14);
}
