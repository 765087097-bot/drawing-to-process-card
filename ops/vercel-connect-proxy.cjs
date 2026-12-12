/**
 * 本地 CONNECT 隧道（只给 Vercel CLI 用，只监听 127.0.0.1）。
 *
 * 为什么需要：本机 DNS 把 api.vercel.com 解析到 76.76.21.21，这个 IP 的 443
 * 被掐（TCP 连不上），而 76.76.21.9 / 76.76.21.22 / 216.198.79.1 是通的。
 * Vercel CLI 67 已是原生二进制，进程内改 DNS 不生效，所以用隧道把
 * api.vercel.com:443 的 TCP 目标换成可用 IP，TLS/SNI 不变。
 *
 * 用法：
 *   $env:CANDIDATE_IP='76.76.21.9'; node ops/vercel-connect-proxy.cjs
 *   另开窗口：$env:HTTPS_PROXY='http://127.0.0.1:8899'; vc --prod --yes
 */
const http = require('node:http');
const net = require('node:net');

const PORT = Number(process.env.PROXY_PORT || 8899);
const IP = process.env.CANDIDATE_IP || '76.76.21.9';
const MAP = { 'api.vercel.com': IP };

const server = http.createServer((req, res) => {
  res.writeHead(405).end('CONNECT only');
});

server.on('connect', (req, clientSocket, head) => {
  const [hostRaw, portRaw] = String(req.url).split(':');
  const host = String(hostRaw).toLowerCase();
  const target = MAP[host] || hostRaw;
  const port = Number(portRaw) || 443;

  if (MAP[host]) console.log(`[proxy] ${host} -> ${target}:${port}`);

  const upstream = net.connect(port, target, () => {
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });

  upstream.on('error', () => {
    try { clientSocket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch {}
  });
  clientSocket.on('error', () => upstream.destroy());
  clientSocket.on('timeout', () => { upstream.destroy(); clientSocket.destroy(); });
});

server.listen(PORT, '127.0.0.1', () => console.log(`[proxy] listening 127.0.0.1:${PORT} -> api.vercel.com:${IP}`));
