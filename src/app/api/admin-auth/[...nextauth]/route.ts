// Isolated NextAuth endpoint for the platform Admin surface so Admin can run
// over standard HTTPS port 443 (/zh/admin/*) with its own __Secure-nori-admin.*
// cookie namespace and container without colliding with workspace /api/auth/*.
export { GET, POST } from '@/app/api/auth/[...nextauth]/route'
