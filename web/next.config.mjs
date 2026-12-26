// Aşamalı taşıma: API şimdilik mevcut sunucudan gelir
export default { rewrites: async () => [{ source: '/api/:path*', destination: 'http://127.0.0.1:3000/api/:path*' }] };
