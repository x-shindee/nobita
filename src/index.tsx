// Main Doraemon Movie Streaming Website Application
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { serveStatic } from 'hono/cloudflare-workers';

import type { HonoEnv } from './types';
import { DatabaseService } from './utils/database';
import { OpenRouterService } from './utils/openrouter';
import { TelegramService } from './utils/telegram';
import {
  hashPassword,
  verifyPassword,
  generateToken,
  verifyToken,
  generateSessionId,
  checkRateLimit,
  getClientIP,
  getUserAgent
} from './utils/auth';

const app = new Hono<HonoEnv>();

// CORS middleware
app.use('/api/*', cors({
  origin: ['*'],
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization']
}));

// Serve static files
app.use('/static/*', serveStatic({ root: './public', manifest: {} }));

// Rate limiting middleware (simplified for local development)
app.use('/api/*', async (c, next) => {
  const ip = getClientIP(c.req.raw);

  // Skip rate limiting if KV is not available (local development)
  if (c.env.KV) {
    const rateLimit = await checkRateLimit(
      c.env.KV,
      ip,
      parseInt(c.env.RATE_LIMIT_REQUESTS || '100'),
      parseInt(c.env.RATE_LIMIT_WINDOW || '3600') * 1000
    );

    if (!rateLimit.allowed) {
      return c.json({ error: 'Rate limit exceeded' }, 429);
    }

    c.header('X-RateLimit-Remaining', rateLimit.remaining.toString());
  }

  await next();
});

// Session middleware (simplified for local development)
app.use('/api/*', async (c, next) => {
  const sessionId = c.req.header('X-Session-ID') || generateSessionId();

  // Skip database session if DB is not available (local development)
  if (c.env.DB) {
    const db = new DatabaseService(c.env.DB);

    let session = await db.getSessionById(sessionId);
    if (!session) {
      session = await db.createSession({
        session_id: sessionId,
        ip_address: getClientIP(c.req.raw),
        user_agent: getUserAgent(c.req.raw),
        expires_at: new Date(Date.now() + parseInt(c.env.SESSION_EXPIRE_HOURS || '24') * 60 * 60 * 1000).toISOString()
      });
    }
    c.set('session', session);
  } else {
    // Create a mock session for local development
    c.set('session', {
      session_id: sessionId,
      ads_watched: 0,
      movies_unlocked: '[]'
    });
  }

  c.header('X-Session-ID', sessionId);
  await next();
});

// Authentication middleware for admin routes (exclude login and verify routes)
app.use('/api/admin/*', async (c, next) => {
  const path = new URL(c.req.url).pathname;

  // Skip authentication for login and verify routes
  if (path === '/api/admin/login' || path === '/api/admin/verify') {
    await next();
    return;
  }

  const token = c.req.header('Authorization')?.replace('Bearer ', '');
  if (!token) {
    return c.json({ error: 'Authorization token required' }, 401);
  }

  const payload = await verifyToken(token, c.env.JWT_SECRET || 'default_jwt_secret');
  if (!payload) {
    return c.json({ error: 'Invalid or expired token' }, 401);
  }

  if (c.env.DB) {
    const db = new DatabaseService(c.env.DB);
    const user = await db.getAdminByUsername(payload.username);
    if (!user || !user.is_active) {
      return c.json({ error: 'User not found or inactive' }, 401);
    }
    c.set('user', user);
  }

  await next();
});

// Analytics tracking middleware (simplified for local development)
app.use('*', async (c, next) => {
  await next();

  // Track page views only if DB is available
  if (c.env.DB) {
    const db = new DatabaseService(c.env.DB);
    const session = c.get('session');

    if (session && c.res.status === 200) {
      await db.recordAnalytic({
        event_type: 'page_view',
        session_id: session.session_id,
        ip_address: getClientIP(c.req.raw),
        user_agent: getUserAgent(c.req.raw),
        referrer: c.req.header('Referer') || undefined,
        additional_data: JSON.stringify({
          path: new URL(c.req.url).pathname,
          method: c.req.method
        })
      });
    }
  }
});

// Homepage route
// Legal pages
const legalTemplate = (c: any, title: string, content: string) => c.html(`
  <!DOCTYPE html>
  <html lang="en">
  <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${title} - ${c.env.SITE_NAME}</title>
      <script src="https://cdn.tailwindcss.com"></script>
      <link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet">
      <style>
          @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;600;700;800&display=swap');
          body { font-family: 'Outfit', sans-serif; }
          .glass-card { 
              background: rgba(255, 255, 255, 0.03); 
              backdrop-filter: blur(10px); 
              border: 1px solid rgba(255, 255, 255, 0.1); 
          }
      </style>
  </head>
  <body class="bg-[#0f172a] text-gray-100 min-h-screen">
      <header class="sticky top-0 z-50 bg-[#0f172a]/80 backdrop-blur-lg border-b border-gray-800">
          <div class="container mx-auto px-6 py-4 flex items-center justify-between">
              <a href="/" class="flex items-center space-x-3 group">
                  <div class="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center text-white shadow-lg">
                      <i class="fas fa-archive"></i>
                  </div>
                  <h1 class="text-2xl font-bold tracking-tight">${c.env.SITE_NAME}</h1>
              </a>
              <a href="/" class="text-sm font-medium hover:text-blue-400">Return to Portal</a>
          </div>
      </header>
      <main class="container mx-auto px-6 py-20 max-w-4xl">
          <div class="glass-card rounded-[2.5rem] p-12">
              ${content}
          </div>
      </main>
      <footer class="py-10 text-center text-gray-500 text-xs">
          &copy; 2026 ${c.env.SITE_NAME} • Non-Commercial Fan Project
      </footer>
  </body>
  </html>
`);

app.get('/terms', (c) => legalTemplate(c, 'Terms of Service', `
    <h2 class="text-4xl font-black mb-8 text-blue-400">Terms of Service</h2>
    <div class="space-y-6 text-gray-300 leading-relaxed">
        <p>Welcome to ${c.env.SITE_NAME}. By accessing this archive, you agree to the following terms:</p>
        <section>
            <h3 class="text-xl font-bold text-white mb-2">1. Non-Commercial Use</h3>
            <p>This site is a fan-created encyclopedic resource. It is strictly for personal, non-commercial use only.</p>
        </section>
        <section>
            <h3 class="text-xl font-bold text-white mb-2">2. Accuracy of Information</h3>
            <p>While we strive for historical accuracy in our archives, we cannot guarantee perfection. Information is provided "as is".</p>
        </section>
        <section>
            <h3 class="text-xl font-bold text-white mb-2">3. User Conduct</h3>
            <p>Users are expected to respect the community and the archival nature of the platform.</p>
        </section>
    </div>
`));

app.get('/privacy', (c) => legalTemplate(c, 'Privacy Policy', `
    <h2 class="text-4xl font-black mb-8 text-blue-400">Privacy Policy</h2>
    <div class="space-y-6 text-gray-300 leading-relaxed">
        <p>Your privacy is important to the Nexus Archive. Our policy is simple:</p>
        <ul class="list-disc pl-6 space-y-4">
            <li><strong>Minimal Tracking:</strong> we only use essential analytics to understand general traffic trends.</li>
            <li><strong>No Data Sales:</strong> Your personal data is never sold to third parties.</li>
            <li><strong>Session Security:</strong> Sessions are used only for site functionality.</li>
        </ul>
        <p class="mt-8">For any privacy concerns, contact ${c.env.CONTACT_EMAIL}.</p>
    </div>
`));

app.get('/dmca', (c) => legalTemplate(c, 'DMCA Policy', `
    <h2 class="text-4xl font-black mb-8 text-blue-400">Copyright & DMCA</h2>
    <div class="space-y-6 text-gray-300 leading-relaxed">
        <p>${c.env.SITE_NAME} is an encyclopedic archive. We do not host copyrighted video files on our servers.</p>
        <section>
            <h3 class="text-xl font-bold text-white mb-2">Reporting Violations</h3>
            <p>If you are a copyright owner and believe that content on our site infringes your rights, please send a formal notice to:</p>
            <p class="font-mono bg-white/5 p-4 rounded-xl mt-2 text-blue-300">${c.env.CONTACT_EMAIL}</p>
        </section>
        <section>
            <h3 class="text-xl font-bold text-white mb-2">Our Stance</h3>
            <p>We support fair use and the promotion of Doraemon's legacy through educational and archival content.</p>
        </section>
    </div>
`));

app.get('/', async (c) => {
  // Use sample data if DB is not available
  let movies = [];
  if (c.env.DB) {
    const db = new DatabaseService(c.env.DB);
    movies = await db.getAllMovies();
  } else {
    // Sample movies for local development without DB
    movies = [
      {
        id: 1,
        title: 'Stand by Me Doraemon',
        year: 2014,
        description: 'A heartwarming 3D animated film featuring Doraemon and Nobita.',
        thumbnail_url: '/static/default-movie.jpg',
        rating: 8.2,
        duration_minutes: 95,
        view_count: 1250,
        download_count: 89
      },
      {
        id: 2,
        title: 'Doraemon: Nobita\'s Treasure Island',
        year: 2018,
        description: 'A swashbuckling adventure as Nobita and the gang search for treasure.',
        thumbnail_url: '/static/default-movie.jpg',
        rating: 8.0,
        duration_minutes: 109,
        view_count: 987,
        download_count: 76
      }
    ];
  }

  return c.html(`
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${c.env.SITE_NAME} - The Future Archive</title>
        <meta name="description" content="${c.env.SITE_DESCRIPTION}">
        <script src="https://cdn.tailwindcss.com"></script>
        <link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet">
        <link href="/static/styles.css" rel="stylesheet">
        <style>
          .doraemon-blue { background: linear-gradient(135deg, #1E40AF, #3B82F6); }
          .doraemon-red { background: linear-gradient(135deg, #DC2626, #EF4444); }
          .doraemon-yellow { background: linear-gradient(135deg, #D97706, #F59E0B); }
          .movie-card { transition: transform 0.3s ease, box-shadow 0.3s ease; }
          .movie-card:hover { transform: translateY(-5px); box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.1); }
        </style>
        ${c.env.GOOGLE_ANALYTICS_ID ? `
        <script async src="https://www.googletagmanager.com/gtag/js?id=${c.env.GOOGLE_ANALYTICS_ID}"></script>
        <script>
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', '${c.env.GOOGLE_ANALYTICS_ID}');
        </script>
        ` : ''}
        ${c.env.ADSENSE_CLIENT_ID ? `
        <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${c.env.ADSENSE_CLIENT_ID}" crossorigin="anonymous"></script>
        ` : ''}
    </head>
    <body class="bg-[#0f172a] text-gray-100 min-h-screen font-sans selection:bg-blue-500 selection:text-white">
        <!-- Decoration -->
        <div class="fixed top-0 left-0 w-full h-full pointer-events-none z-0 overflow-hidden">
            <div class="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-blue-600/10 rounded-full blur-[120px]"></div>
            <div class="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-yellow-600/10 rounded-full blur-[120px]"></div>
        </div>
        <!-- Header -->
        <header class="sticky top-0 z-50 bg-[#0f172a]/80 backdrop-blur-lg border-b border-gray-800">
            <div class="container mx-auto px-6 py-4">
                <div class="flex items-center justify-between">
                    <a href="/" class="flex items-center space-x-3 group">
                        <div class="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center group-hover:rotate-12 transition-transform shadow-lg shadow-blue-600/20">
                            <i class="fas fa-archive text-xl text-white"></i>
                        </div>
                        <div>
                            <h1 class="text-2xl font-bold tracking-tight">${c.env.SITE_NAME}</h1>
                            <p class="text-[10px] text-blue-400 uppercase tracking-widest font-bold">The Future Archive</p>
                        </div>
                    </a>
                    <nav class="hidden md:flex items-center space-x-8">
                        <a href="/" class="text-sm font-medium hover:text-blue-400 transition-colors">Home</a>
                        <a href="/movies" class="text-sm font-medium hover:text-blue-400 transition-colors">Archive</a>
                        <a href="/blog" class="text-sm font-medium hover:text-blue-400 transition-colors">Chronicles</a>
                    </nav>
                </div>
            </div>
        </header>

        <!-- Main Content -->
        <main class="container mx-auto px-6 py-12 relative z-10">
            <!-- Hero Section -->
            <section class="mb-20 text-center lg:text-left flex flex-col lg:flex-row items-center gap-12">
                <div class="lg:w-1/2 space-y-6">
                    <div class="inline-flex items-center px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-bold uppercase tracking-wider">
                        <span class="flex h-2 w-2 rounded-full bg-blue-400 mr-2 animate-pulse"></span>
                        New Movies Added Weekly
                    </div>
                    <h2 class="text-5xl md:text-7xl font-extrabold leading-tight">
                        Experience <br/>
                        <span class="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-blue-600">Doraemon</span> <br/>
                        Like Never Before
                    </h2>
                    <p class="text-lg text-gray-400 max-w-xl mx-auto lg:mx-0 leading-relaxed">
                        Explore the vast history of Doraemon cinematic achievements. 
                        A curated encyclopedia of gadgets, characters, and cinematic milestones, 
                        meticulously archived for future generations.
                    </p>
                    <div class="flex flex-wrap justify-center lg:justify-start gap-4">
                        <a href="/movies" class="px-8 py-4 bg-blue-600 text-white rounded-2xl font-bold hover:bg-blue-700 transition-all shadow-xl shadow-blue-600/30 flex items-center">
                            Start Watching <i class="fas fa-play ml-3 text-sm"></i>
                        </a>
                        <a href="/blog" class="px-8 py-4 bg-white/5 border border-white/10 text-white rounded-2xl font-bold hover:bg-white/10 transition-all flex items-center">
                             View Blog <i class="fas fa-chevron-right ml-3 text-sm"></i>
                        </a>
                    </div>
                </div>
                <div class="lg:w-1/2 relative">
                    <div class="relative z-10 rounded-3xl overflow-hidden shadow-2xl shadow-blue-900/40 border border-white/10">
                        <img src="/static/default-movie.jpg" class="w-full h-auto" alt="Hero Image">
                        <div class="absolute inset-0 bg-gradient-to-t from-[#0f172a] via-transparent to-transparent"></div>
                    </div>
                    <!-- Decorative Elements -->
                    <div class="absolute -top-6 -right-6 w-24 h-24 bg-yellow-500 rounded-2xl rotate-12 -z-10 animate-bounce"></div>
                    <div class="absolute -bottom-6 -left-6 w-24 h-24 bg-red-500 rounded-full -z-10 animate-pulse"></div>
                </div>
            </section>

            <!-- Advertisement Banner -->
            ${c.env.ADSENSE_CLIENT_ID ? `
            <section class="mb-12">
                <div class="text-center">
                    <p class="text-sm text-gray-500 mb-2">Advertisement</p>
                    <div class="mx-auto">
                        <ins class="adsbygoogle"
                             style="display:block"
                             data-ad-client="${c.env.ADSENSE_CLIENT_ID}"
                             data-ad-slot="${c.env.ADSENSE_SLOT_ID || '1234567890'}"
                             data-ad-format="auto"
                             data-full-width-responsive="true"></ins>
                        <script>
                             (adsbygoogle = window.adsbygoogle || []).push({});
                        </script>
                    </div>
                </div>
            </section>
            ` : `
            <!-- Manager Quote Placeholder -->
            <section class="mb-20">
                <div class="text-center group">
                    <div class="relative overflow-hidden bg-gradient-to-r from-blue-600/5 to-purple-400/5 backdrop-blur-md border border-white/5 text-white py-12 px-6 rounded-[2rem] mx-auto max-w-5xl">
                        <i class="fas fa-quote-left text-4xl mb-6 text-blue-500/40"></i>
                        <h3 class="text-2xl font-medium mb-6 italic text-gray-300 leading-relaxed max-w-3xl mx-auto">
                            &ldquo;The bad thing about humans is that we make mistakes, but the good thing about humans is that we can learn from those mistakes.&rdquo;
                        </h3>
                        <div class="flex items-center justify-center gap-4">
                            <div class="w-10 h-10 bg-blue-600/20 rounded-full flex items-center justify-center border border-blue-500/20">
                                <i class="fas fa-user-graduate text-blue-400"></i>
                            </div>
                            <div class="text-left">
                                <p class="text-sm font-bold text-white">${c.env.SITE_MANAGER}</p>
                                <p class="text-[10px] text-gray-500 uppercase tracking-widest font-bold">Archive Manager</p>
                            </div>
                        </div>
                    </div>
                </div>
            </section>
            `}

            <!-- Movies Grid -->
            <section>
                <div class="flex items-center justify-between mb-12">
                    <h3 class="text-3xl font-extrabold tracking-tight">
                        Featured <span class="text-blue-500">Adventures</span>
                    </h3>
                    <div class="flex gap-2">
                         <button class="w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center hover:bg-blue-600 transition-colors"><i class="fas fa-th-large"></i></button>
                         <button class="w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center hover:bg-blue-600 transition-colors"><i class="fas fa-list"></i></button>
                    </div>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-10" id="movies-grid">
                    ${movies.map(movie => `
                        <div class="movie-card group bg-white/5 border border-white/10 rounded-[2rem] overflow-hidden hover:bg-white/[0.08] transition-all">
                            <div class="relative aspect-video overflow-hidden">
                                <img src="${movie.thumbnail_url || '/static/default-movie.jpg'}" 
                                     alt="${movie.title}" 
                                     class="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700">
                                <div class="absolute inset-0 bg-gradient-to-t from-[#0f172a] via-[#0f172a]/20 to-transparent"></div>
                                <div class="absolute top-4 left-4">
                                    <span class="bg-blue-600/90 backdrop-blur-md text-white px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest">
                                        ${movie.year || 'Classic'}
                                    </span>
                                </div>
                                <div class="absolute bottom-4 right-4 flex gap-2">
                                     <div class="flex items-center bg-black/60 backdrop-blur-md text-yellow-500 px-2 py-1 rounded-lg text-xs font-bold">
                                         <i class="fas fa-star mr-1"></i> ${movie.rating || '8.2'}
                                     </div>
                                </div>
                            </div>
                            <div class="p-8">
                                <h4 class="text-xl font-bold mb-3 group-hover:text-blue-400 transition-colors line-clamp-1">${movie.title}</h4>
                                <p class="text-sm text-gray-400 mb-6 line-clamp-2 leading-relaxed">
                                    ${movie.description || 'Join Doraemon and friends on their latest magical quest across space and time.'}
                                </p>
                                <div class="flex items-center justify-between">
                                    <div class="flex items-center space-x-4">
                                         <div class="flex items-center text-[10px] text-gray-500 uppercase font-bold tracking-widest">
                                            <i class="fas fa-clock mr-1 text-blue-500"></i> ${movie.duration_minutes || 90}m
                                         </div>
                                         <div class="flex items-center text-[10px] text-gray-500 uppercase font-bold tracking-widest">
                                            <i class="fas fa-eye mr-1 text-blue-500"></i> ${movie.view_count || 0}
                                         </div>
                                    </div>
                                    <div class="flex gap-3">
                                        <button onclick="watchMovie(${movie.id})" 
                                                class="w-10 h-10 bg-blue-600 text-white rounded-full flex items-center justify-center hover:bg-blue-700 transition-colors shadow-lg shadow-blue-600/20">
                                            <i class="fas fa-play text-xs"></i>
                                        </button>
                                        <a href="/movie/${movie.id}/blog" 
                                           class="w-10 h-10 bg-yellow-500 text-white rounded-full flex items-center justify-center hover:bg-yellow-600 transition-colors shadow-lg shadow-yellow-600/20">
                                            <i class="fas fa-pen-nib text-xs"></i>
                                        </a>
                                    </div>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            </section>

            <!-- Features Section -->
            <section class="mt-16 grid grid-cols-1 md:grid-cols-3 gap-8">
                <div class="text-center p-6 bg-white rounded-xl shadow-lg">
                    <div class="doraemon-blue w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                        <i class="fas fa-history text-2xl text-white"></i>
                    </div>
                    <h4 class="text-xl font-bold text-gray-800 mb-3">Archive Chronicles</h4>
                    <p class="text-gray-600">Explore deep, AI-enriched historical records for every cinematic journey in the franchise.</p>
                </div>
                <div class="text-center p-6 bg-white rounded-xl shadow-lg">
                    <div class="doraemon-red w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                        <i class="fas fa-database text-2xl text-white"></i>
                    </div>
                    <h4 class="text-xl font-bold text-gray-800 mb-3">Unified Records</h4>
                    <p class="text-gray-600">Access trailers, historical trivia, and production milestones meticulously preserved here.</p>
                </div>
                <div class="text-center p-6 bg-white rounded-xl shadow-lg">
                    <div class="doraemon-yellow w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4">
                        <i class="fas fa-shield-alt text-2xl text-white"></i>
                    </div>
                    <h4 class="text-xl font-bold text-gray-800 mb-3">Safe Preservation</h4>
                    <p class="text-gray-600">A curated, non-commercial fan project dedicated to preserving the legacy of Fujiko F. Fujio.</p>
                </div>
            </section>
        </main>

        <!-- Footer -->
        <footer class="bg-[#0f172a] border-t border-gray-800 text-gray-400 pt-20 pb-10 mt-20 relative overflow-hidden">
            <!-- Footer Decoration -->
            <div class="absolute bottom-0 right-0 w-96 h-96 bg-blue-600/5 rounded-full blur-[100px] -z-10"></div>
            
            <div class="container mx-auto px-6">
                <div class="grid grid-cols-1 md:grid-cols-4 gap-12 mb-16">
                    <div class="col-span-1 md:col-span-1">
                        <div class="flex items-center space-x-3 mb-6">
                            <div class="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center">
                                <i class="fas fa-archive text-xl text-white"></i>
                            </div>
                            <span class="text-2xl font-bold text-white tracking-tight">${c.env.SITE_NAME}</span>
                        </div>
                        <p class="text-sm leading-relaxed mb-6">
                            The definitive encyclopedic resource for Doraemon cinematic history. Exploring gadgets, timelines, and the philosophy of the 22nd century.
                        </p>
                        <!-- Verified Badge -->
                        <div class="inline-flex items-center bg-yellow-500/10 border border-yellow-500/30 rounded-2xl px-4 py-3 group hover:bg-yellow-500/20 transition-all cursor-default">
                            <div class="relative">
                                <div class="w-10 h-10 bg-gradient-to-tr from-yellow-400 to-yellow-600 rounded-lg flex items-center justify-center text-black shadow-lg shadow-yellow-500/20">
                                    <i class="fas fa-crown text-sm"></i>
                                </div>
                                <div class="absolute -top-1 -right-1 w-3 h-3 bg-green-500 border-2 border-[#0f172a] rounded-full animate-pulse"></div>
                            </div>
                            <div class="ml-3">
                                <p class="text-[10px] uppercase tracking-widest font-black text-yellow-500 leading-none mb-1">Developer</p>
                                <p class="text-sm font-bold text-white group-hover:text-yellow-400 transition-colors">VJ <i class="fas fa-check-circle ml-1 text-[10px] text-blue-400"></i></p>
                            </div>
                        </div>
                    </div>
                    
                    <div>
                        <h4 class="text-white font-bold uppercase tracking-widest text-xs mb-6">Navigation</h4>
                        <ul class="space-y-4 text-sm">
                            <li><a href="/" class="hover:text-blue-500 transition-colors flex items-center"><i class="fas fa-chevron-right text-[10px] mr-2 opacity-50"></i> Home</a></li>
                            <li><a href="/movies" class="hover:text-blue-500 transition-colors flex items-center"><i class="fas fa-chevron-right text-[10px] mr-2 opacity-50"></i> Movies Library</a></li>
                            <li><a href="/blog" class="hover:text-blue-500 transition-colors flex items-center"><i class="fas fa-chevron-right text-[10px] mr-2 opacity-50"></i> Adventure Blog</a></li>
                        </ul>
                    </div>

                    <div>
                        <h4 class="text-white font-bold uppercase tracking-widest text-xs mb-6">Legal</h4>
                        <ul class="space-y-4 text-sm">
                            <li><a href="/terms" class="hover:text-blue-500 transition-colors flex items-center"><i class="fas fa-balance-scale text-[10px] mr-2 opacity-50"></i> Terms of Service</a></li>
                            <li><a href="/privacy" class="hover:text-blue-500 transition-colors flex items-center"><i class="fas fa-user-shield text-[10px] mr-2 opacity-50"></i> Privacy Policy</a></li>
                            <li><a href="/dmca" class="hover:text-blue-500 transition-colors flex items-center"><i class="fas fa-file-contract text-[10px] mr-2 opacity-50"></i> Copyright DMCA</a></li>
                            <li><a href="mailto:${c.env.CONTACT_EMAIL}" class="hover:text-blue-500 transition-colors flex items-center"><i class="fas fa-envelope text-[10px] mr-2 opacity-50"></i> Contact Staff</a></li>
                        </ul>
                    </div>

                    <div>
                        <h4 class="text-white font-bold uppercase tracking-widest text-xs mb-6">The Future Archive</h4>
                        <p class="text-xs mb-4 leading-relaxed text-gray-500 italic">"Stay updated with new cinematic records and historical entries added to the Nexus."</p>
                        <div class="flex gap-2">
                            <input type="email" placeholder="Your futuristic email..." class="bg-white/5 border border-white/10 rounded-lg px-4 py-2 text-xs w-full focus:outline-none focus:border-blue-500 transition-colors">
                            <button class="bg-blue-600 text-white rounded-lg px-4 py-2 text-xs font-bold hover:bg-blue-700 transition-colors"><i class="fas fa-paper-plane"></i></button>
                        </div>
                    </div>
                </div>

                <div class="pt-8 border-t border-gray-800 flex flex-col md:flex-row justify-between items-center gap-6">
                    <p class="text-xs">
                        &copy; 2026 ${c.env.SITE_NAME}. Made with <i class="fas fa-heart text-red-500 mx-1"></i> by Vibe Coding.
                    </p>
                    <div class="flex gap-6 text-lg">
                        <a href="#" class="hover:text-blue-400 transition-colors"><i class="fab fa-twitter"></i></a>
                        <a href="#" class="hover:text-blue-500 transition-colors"><i class="fab fa-discord"></i></a>
                        <a href="#" class="hover:text-blue-600 transition-colors"><i class="fab fa-telegram"></i></a>
                    </div>
                </div>
            </div>
        </footer>

        <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
        <script src="/static/app.js"></script>
        <script>
            // Konami Code for admin access
            let konamiSequence = [];
            const konamiCode = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'KeyB', 'KeyA'];
            
            document.addEventListener('keydown', function(e) {
                konamiSequence.push(e.code);
                if (konamiSequence.length > konamiCode.length) {
                    konamiSequence.shift();
                }
                
                if (JSON.stringify(konamiSequence) === JSON.stringify(konamiCode)) {
                    window.location.href = '/awd';
                    konamiSequence = [];
                }
            });
        </script>
    </body>
    </html>
  `);
});

// Import route modules
import authRoutes from './routes/auth';
import movieRoutes from './routes/movies';
import adminRoutes from './routes/admin';
import streamingRoutes from './routes/streaming';

// Mount route modules
app.route('/', authRoutes);
app.route('/', movieRoutes);
app.route('/', adminRoutes);
app.route('/', streamingRoutes);

export default app;
