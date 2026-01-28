// Movie routes for public access
import { Hono } from 'hono';
import type { HonoEnv, MovieRequest, MovieResponse, BlogGenerationRequest } from '../types';
import { DatabaseService } from '../utils/database';
import { OpenRouterService } from '../utils/openrouter';
import { getClientIP, getUserAgent } from '../utils/auth';

const movies = new Hono<HonoEnv>();

// Get all movies (public)
movies.get('/api/movies', async (c) => {
    try {
        const db = new DatabaseService(c.env.DB);
        const allMovies = await db.getAllMovies();

        // Enhance movies with parsed data
        const enhancedMovies = allMovies.map(movie => ({
            ...movie,
            characters_list: movie.characters ? JSON.parse(movie.characters) : [],
            ott_list: movie.ott_availability ? JSON.parse(movie.ott_availability) : []
        }));

        return c.json({
            success: true,
            movies: enhancedMovies
        });

    } catch (error) {
        console.error('Get movies error:', error);
        return c.json({ success: false, message: 'Failed to fetch movies' }, 500);
    }
});

// Get single movie by ID (public)
movies.get('/api/movies/:id', async (c) => {
    try {
        const movieId = parseInt(c.req.param('id'));
        if (isNaN(movieId)) {
            return c.json({ success: false, message: 'Invalid movie ID' }, 400);
        }

        const db = new DatabaseService(c.env.DB);
        const movie = await db.getMovieById(movieId);

        if (!movie || !movie.is_active) {
            return c.json({ success: false, message: 'Movie not found' }, 404);
        }

        // Track movie view
        const session = c.get('session');
        if (session) {
            await db.recordAnalytic({
                event_type: 'movie_view',
                entity_type: 'movie',
                entity_id: movieId,
                session_id: session.session_id,
                ip_address: getClientIP(c.req.raw),
                user_agent: getUserAgent(c.req.raw)
            });
        }

        // Enhance movie with parsed data
        const enhancedMovie = {
            ...movie,
            characters_list: movie.characters ? JSON.parse(movie.characters) : [],
            ott_list: movie.ott_availability ? JSON.parse(movie.ott_availability) : []
        };

        return c.json({
            success: true,
            movie: enhancedMovie
        });

    } catch (error) {
        console.error('Get movie error:', error);
        return c.json({ success: false, message: 'Failed to fetch movie' }, 500);
    }
});

// Get movie blog
movies.get('/api/movies/:id/blog', async (c) => {
    try {
        const movieId = parseInt(c.req.param('id'));
        if (isNaN(movieId)) {
            return c.json({ success: false, message: 'Invalid movie ID' }, 400);
        }

        const db = new DatabaseService(c.env.DB);

        // Get movie first to verify it exists
        const movie = await db.getMovieById(movieId);
        if (!movie || !movie.is_active) {
            return c.json({ success: false, message: 'Movie not found' }, 404);
        }

        // Get existing blog
        let blog = await db.getBlogByMovieId(movieId);

        if (!blog) {
            // Generate blog if it doesn't exist
            try {
                const openRouter = new OpenRouterService(c.env.OPENROUTER_API_KEY);
                const generatedBlog = await openRouter.generateBlogPost(movie);

                blog = await db.createBlog({
                    movie_id: movieId,
                    title: generatedBlog.title,
                    content: generatedBlog.content,
                    summary: generatedBlog.summary,
                    keywords: generatedBlog.keywords
                });
            } catch (error) {
                console.error('Blog generation error:', error);
                return c.json({ success: false, message: 'Blog not available' }, 503);
            }
        }

        // Track blog view
        const session = c.get('session');
        if (session) {
            await db.recordAnalytic({
                event_type: 'blog_view',
                entity_type: 'blog',
                entity_id: blog!.id,
                session_id: session.session_id,
                ip_address: getClientIP(c.req.raw),
                user_agent: getUserAgent(c.req.raw)
            });

            await db.incrementBlogViews(blog!.id);
        }

        return c.json({
            success: true,
            blog: blog!,
            movie: {
                id: movie.id,
                title: movie.title,
                year: movie.year,
                characters_list: movie.characters ? JSON.parse(movie.characters) : [],
                ott_list: movie.ott_availability ? JSON.parse(movie.ott_availability) : []
            }
        });

    } catch (error) {
        console.error('Get blog error:', error);
        return c.json({ success: false, message: 'Failed to fetch blog' }, 500);
    }
});

// Movie blog page
movies.get('/movie/:id/blog', async (c) => {
    try {
        const movieId = parseInt(c.req.param('id'));
        if (isNaN(movieId)) {
            return c.html('<h1>Invalid Movie ID</h1>', 400);
        }

        const db = new DatabaseService(c.env.DB);

        // Get movie and blog data
        const movie = await db.getMovieById(movieId);
        if (!movie || !movie.is_active) {
            return c.html('<h1>Movie Not Found</h1>', 404);
        }

        let blog = await db.getBlogByMovieId(movieId);
        if (!blog) {
            // Generate blog on-the-fly
            try {
                const openRouter = new OpenRouterService(c.env.OPENROUTER_API_KEY);
                const generatedBlog = await openRouter.generateBlogPost(movie);

                blog = await db.createBlog({
                    movie_id: movieId,
                    title: generatedBlog.title,
                    content: generatedBlog.content,
                    summary: generatedBlog.summary,
                    keywords: generatedBlog.keywords
                });
            } catch (error) {
                console.error('Blog generation error:', error);
                blog = {
                    title: `${movie.title}: A Doraemon Adventure`,
                    content: '<p>Blog content is being generated. Please check back soon!</p>',
                    summary: `Discover ${movie.title}, a wonderful Doraemon movie.`,
                    keywords: `Doraemon, ${movie.title}, anime movie`
                } as any;
            }
        }

        const characters = movie.characters ? JSON.parse(movie.characters) : [];
        const ottPlatforms = movie.ott_availability ? JSON.parse(movie.ott_availability) : [];

        return c.html(`
      <!DOCTYPE html>
      <html lang="en">
      <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>${blog!.title} - ${c.env.SITE_NAME}</title>
          <meta name="description" content="${blog!.summary}">
          <meta name="keywords" content="${blog!.keywords}">
          <meta property="og:title" content="${blog!.title}">
          <meta property="og:description" content="${blog!.summary}">
          <meta property="og:image" content="${movie.thumbnail_url || '/static/default-movie.jpg'}">
          <meta property="og:type" content="article">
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
            .blog-content h2 { @apply text-3xl font-bold text-blue-400 mt-12 mb-6; }
            .blog-content h3 { @apply text-2xl font-semibold text-blue-300 mt-10 mb-5; }
            .blog-content p { @apply text-gray-300 leading-relaxed mb-6 text-lg; }
            .blog-content ul { @apply list-disc list-inside text-gray-300 mb-8 space-y-3; }
            .blog-content li { @apply ml-6; }
            .blog-content strong { @apply text-white font-bold; }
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
      </head>
      <body class="bg-[#0f172a] text-gray-100 min-h-screen">
          <div class="fixed top-0 left-0 w-full h-full pointer-events-none z-0 overflow-hidden">
              <div class="absolute top-[10%] left-[10%] w-[30%] h-[30%] bg-blue-600/10 rounded-full blur-[120px]"></div>
              <div class="absolute bottom-[20%] right-[10%] w-[40%] h-[40%] bg-yellow-600/5 rounded-full blur-[150px]"></div>
          </div>

          <!-- Header -->
          <header class="sticky top-0 z-50 bg-[#0f172a]/80 backdrop-blur-lg border-b border-gray-800">
              <div class="container mx-auto px-6 py-4">
                  <div class="flex items-center justify-between">
                      <a href="/" class="flex items-center space-x-3 group">
                          <div class="w-10 h-10 bg-blue-600 rounded-xl flex items-center justify-center shadow-lg">
                              <i class="fas fa-archive text-xl text-white"></i>
                          </div>
                          <div>
                              <h1 class="text-2xl font-bold tracking-tight">${c.env.SITE_NAME}</h1>
                              <p class="text-[10px] text-blue-400 uppercase tracking-widest font-bold">The Future Archive</p>
                          </div>
                      </a>
                      <nav class="hidden md:flex items-center space-x-8">
                          <a href="/" class="text-sm font-medium hover:text-blue-400">Home</a>
                          <a href="/movies" class="text-sm font-medium hover:text-blue-400">Archive</a>
                          <a href="/watch/${movieId}" class="text-xs font-bold uppercase tracking-widest bg-blue-600 px-4 py-2 rounded-full hover:bg-blue-700 transition-all">
                              <i class="fas fa-database mr-2 text-[10px]"></i> Access Record
                          </a>
                      </nav>
                  </div>
              </div>
          </header>

          <main class="container mx-auto px-6 py-12 relative z-10">
              <!-- Movie Info Section -->
              <section class="mb-16">
                  <div class="glass-card rounded-[2.5rem] overflow-hidden">
                      <div class="md:flex">
                          <div class="md:w-1/3 relative group">
                              <img src="${movie.thumbnail_url || '/static/default-movie.jpg'}" 
                                   alt="${movie.title}" 
                                   class="w-full h-full object-cover">
                              <div class="absolute inset-0 bg-gradient-to-t from-[#0f172a] via-transparent to-transparent"></div>
                          </div>
                          <div class="md:w-2/3 p-10">
                              <div class="flex flex-wrap items-center gap-4 mb-6">
                                  <span class="bg-blue-600/20 text-blue-400 px-4 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest border border-blue-500/20">
                                      ${movie.year || 'Classic'}
                                  </span>
                                  <span class="bg-yellow-500/20 text-yellow-500 px-4 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest border border-yellow-500/20">
                                      <i class="fas fa-star mr-1"></i> ${movie.rating || '8.2'}
                                  </span>
                              </div>
                              
                              <h1 class="text-4xl md:text-5xl font-black mb-6 tracking-tight">${movie.title}</h1>
                              
                              ${movie.description ? `
                              <p class="text-gray-400 text-lg mb-8 leading-relaxed max-w-2xl">${movie.description}</p>
                              ` : ''}
                              
                              <div class="flex flex-wrap gap-8 mb-10">
                                  ${characters.length > 0 ? `
                                  <div>
                                      <p class="text-[10px] uppercase tracking-widest font-black text-gray-500 mb-3">Key Characters</p>
                                      <div class="flex flex-wrap gap-2">
                                          ${characters.slice(0, 4).map((char: string) => `
                                              <span class="bg-white/5 border border-white/10 px-3 py-1 rounded-lg text-xs font-medium">${char}</span>
                                          `).join('')}
                                      </div>
                                  </div>
                                  ` : ''}
                              </div>
                              
                              <div class="flex items-center gap-4">
                                  <a href="/watch/${movieId}" 
                                     class="bg-blue-600 text-white px-8 py-4 rounded-2xl font-bold hover:bg-blue-700 transition-all shadow-xl shadow-blue-600/20 group">
                                      <i class="fas fa-play mr-2 group-hover:scale-110 transition-transform"></i> Watch Full Movie
                                  </a>
                              </div>
                          </div>
                      </div>
                  </div>
              </section>

              <!-- Blog Content -->
              <section class="max-w-4xl mx-auto">
                  <article class="glass-card rounded-[2.5rem] p-8 md:p-16">
                      <header class="mb-12 border-b border-white/10 pb-10">
                          <div class="flex items-center gap-3 mb-4 text-blue-400 text-xs font-bold uppercase tracking-widest">
                            <i class="fas fa-history"></i> Archive Analysis
                          </div>
                          <h1 class="text-4xl md:text-6xl font-black mb-6 tracking-tight leading-tight">${blog!.title}</h1>
                          <div class="flex items-center text-gray-500 text-sm font-medium">
                              <i class="fas fa-eye mr-2"></i>
                              <span>${blog!.view_count || 0} READS</span>
                              <span class="mx-4 text-gray-800">|</span>
                              <i class="fas fa-calendar mr-2"></i>
                              <span>2026 EDITION</span>
                          </div>
                      </header>
                      
                      <div class="blog-content">
                          ${blog!.content}
                      </div>
                      
                      <footer class="mt-16 pt-10 border-t border-white/10">
                          <div class="flex flex-col md:flex-row items-center justify-between gap-8">
                              <div class="flex items-center gap-6">
                                  <button onclick="likePost()" class="group flex items-center gap-3 text-gray-400 hover:text-red-500 transition-all">
                                      <div class="w-12 h-12 bg-white/5 rounded-full flex items-center justify-center group-hover:bg-red-500/10 border border-white/10 group-hover:border-red-500/20">
                                        <i class="fas fa-heart"></i>
                                      </div>
                                      <span class="font-bold text-xs uppercase tracking-widest">Love this</span>
                                  </button>
                                  <button onclick="sharePost()" class="group flex items-center gap-3 text-gray-400 hover:text-blue-500 transition-all">
                                      <div class="w-12 h-12 bg-white/5 rounded-full flex items-center justify-center group-hover:bg-blue-500/10 border border-white/10 group-hover:border-blue-500/20">
                                        <i class="fas fa-share-alt"></i>
                                      </div>
                                      <span class="font-bold text-xs uppercase tracking-widest">Share</span>
                                  </button>
                              </div>
                              <a href="/watch/${movieId}" 
                                 class="bg-gradient-to-r from-blue-600 to-blue-700 text-white px-8 py-4 rounded-2xl font-bold hover:shadow-2xl hover:shadow-blue-600/40 transition-all">
                                  Start Watching
                              </a>
                          </div>
                      </footer>
                  </article>
              </section>
          </main>

          <footer class="bg-[#0f172a] border-t border-gray-800 text-gray-600 py-16 text-center relative z-10">
              <div class="container mx-auto px-6">
                  <p class="text-sm">© 2026 ${c.env.SITE_NAME}. Made with <i class="fas fa-heart text-red-500 mx-1"></i> by Vibe Coding.</p>
              </div>
          </footer>

          <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
          <script>
              function shareMovie() {
                  if (navigator.share) {
                      navigator.share({
                          title: '${blog!.title}',
                          text: '${blog!.summary}',
                          url: window.location.href
                      });
                  } else {
                      navigator.clipboard.writeText(window.location.href);
                      alert('Link copied to clipboard!');
                  }
              }
              
              function sharePost() {
                  shareMovie();
              }
              
              function likePost() {
                  // Track like interaction
                  axios.post('/api/analytics/track', {
                      event_type: 'blog_view',
                      entity_type: 'blog',
                      entity_id: ${blog!.id || movieId},
                      additional_data: { action: 'like' }
                  });
                  
                  alert('Thanks for liking this post!');
              }
          </script>
      </body>
      </html>
    `);

    } catch (error) {
        console.error('Movie blog page error:', error);
        return c.html('<h1>Error Loading Blog</h1>', 500);
    }
});

// All Movies Gallery Page
movies.get('/movies', async (c) => {
    try {
        const db = new DatabaseService(c.env.DB);
        let allMovies = [];

        if (c.env.DB) {
            allMovies = await db.getAllMovies();
        } else {
            // Fallback sample movies for local development
            allMovies = [
                { id: 1, title: 'Stand by Me Doraemon', year: 2014, rating: 8.8, thumbnail_url: '/static/movies/stand-by-me-2014.jpg', description: 'Revolutionary 3D CGI film focusing on the emotional bond between Nobita and Doraemon.' },
                { id: 2, title: 'Doraemon: Nobita\'s New Dinosaur', year: 2020, rating: 8.3, thumbnail_url: '/static/movies/new-dinosaur-2020.jpg', description: 'Twin dinosaur adventure focusing on evolution, adaptation, and the bonds between species.' }
            ];
        }

        const decades = {
            '1980s': allMovies.filter(m => m.year && m.year >= 1980 && m.year < 1990),
            '1990s': allMovies.filter(m => m.year && m.year >= 1990 && m.year < 2000),
            '2000s': allMovies.filter(m => m.year && m.year >= 2000 && m.year < 2010),
            '2010s': allMovies.filter(m => m.year && m.year >= 2010 && m.year < 2020),
            '2020s': allMovies.filter(m => m.year && m.year >= 2020)
        };

        return c.html(`
      <!DOCTYPE html>
      <html lang="en">
      <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>All Doraemon Movies - ${c.env.SITE_NAME}</title>
          <meta name="description" content="Complete collection of Doraemon movies from 1980 to 2026. Watch and discover all the adventures!">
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
          ${c.env.GOOGLE_ANALYTICS_ID ? `
          <script async src="https://www.googletagmanager.com/gtag/js?id=${c.env.GOOGLE_ANALYTICS_ID}"></script>
          <script>
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', '${c.env.GOOGLE_ANALYTICS_ID}');
          </script>
          ` : ''}
      </head>
      <body class="bg-[#0f172a] text-gray-100 min-h-screen">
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
                              <p class="text-[10px] text-blue-400 uppercase tracking-widest font-bold">Premium Stream</p>
                          </div>
                      </a>
                      <nav class="hidden md:flex items-center space-x-8">
                          <a href="/" class="text-sm font-medium hover:text-blue-400 transition-colors">Home</a>
                          <a href="/movies" class="text-white border-b-2 border-blue-500 pb-1 text-sm font-medium">Archive</a>
                          <a href="/blog" class="text-sm font-medium hover:text-blue-400 transition-colors">Chronicles</a>
                      </nav>
                  </div>
              </div>
          </header>

          <main class="container mx-auto px-6 py-12 relative z-10">
              <!-- Hero Section -->
              <section class="text-center mb-20">
                  <div class="inline-flex items-center px-4 py-2 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-bold uppercase tracking-widest mb-6">
                      <i class="fas fa-film mr-2"></i> The Complete Archive
                  </div>
                  <h2 class="text-5xl md:text-7xl font-extrabold tracking-tight mb-6">
                      Doraemon <span class="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-blue-600">Cinematic</span> Universe
                  </h2>
                  <p class="text-xl text-gray-400 max-w-3xl mx-auto mb-12 leading-relaxed">
                      Deep dive into ${allMovies.length} epic adventures from 1980 to the present day. 
                      Every gadget, every journey, and every memory, all in one place.
                  </p>
                  
                  <!-- Movie Stats -->
                  <div class="grid grid-cols-2 md:grid-cols-4 gap-6 max-w-4xl mx-auto">
                      <div class="glass-card rounded-2xl p-6">
                          <div class="text-3xl font-black text-blue-500 mb-1">${allMovies.length}</div>
                          <div class="text-[10px] uppercase tracking-widest font-bold text-gray-500">Total Movies</div>
                      </div>
                      <div class="glass-card rounded-2xl p-6">
                          <div class="text-3xl font-black text-blue-500 mb-1">47</div>
                          <div class="text-[10px] uppercase tracking-widest font-bold text-gray-500">Years of History</div>
                      </div>
                      <div class="glass-card rounded-2xl p-6">
                          <div class="text-3xl font-black text-blue-500 mb-1">5</div>
                          <div class="text-[10px] uppercase tracking-widest font-bold text-gray-500">Decades</div>
                      </div>
                      <div class="glass-card rounded-2xl p-6">
                          <div class="text-3xl font-black text-blue-500 mb-1">∞</div>
                          <div class="text-[10px] uppercase tracking-widest font-bold text-gray-500">Adventures</div>
                      </div>
                  </div>
              </section>

              <!-- Movies by Decade -->
              ${Object.entries(decades).map(([decade, movies]) => `
                ${movies.length > 0 ? `
                <section class="mb-20">
                    <div class="flex items-center justify-between mb-10">
                        <h3 class="text-3xl font-extrabold tracking-tight">${decade} <span class="text-blue-500">Collection</span></h3>
                        <div class="px-4 py-1 rounded-full bg-white/5 border border-white/10 text-[10px] font-bold uppercase tracking-widest">
                            ${movies.length} TITLES
                        </div>
                    </div>
                    
                    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-8">
                        ${movies.map(movie => `
                            <div class="group bg-white/5 border border-white/10 rounded-[2rem] overflow-hidden hover:bg-white/[0.08] transition-all">
                                <div class="relative aspect-[3/4] overflow-hidden">
                                    <img src="${movie.thumbnail_url || '/static/default-movie.jpg'}" 
                                         alt="${movie.title}" 
                                         class="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700">
                                    <div class="absolute inset-0 bg-gradient-to-t from-[#0f172a] via-[#0f172a]/40 to-transparent"></div>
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
                                <div class="p-6">
                                    <h4 class="text-lg font-bold mb-3 line-clamp-2 group-hover:text-blue-400 transition-colors">${movie.title}</h4>
                                    <div class="flex items-center justify-between mt-4">
                                        <div class="flex items-center text-[10px] text-gray-500 uppercase font-bold tracking-widest">
                                            <i class="fas fa-clock mr-1 text-blue-500"></i> ${movie.duration_minutes || 90}m
                                        </div>
                                        <div class="flex gap-2">
                                            <button onclick="watchMovie(${movie.id})" 
                                                    class="w-8 h-8 bg-blue-600 text-white rounded-full flex items-center justify-center hover:bg-blue-700 transition-colors shadow-lg shadow-blue-600/20">
                                                <i class="fas fa-play text-[10px]"></i>
                                            </button>
                                            <a href="/movie/${movie.id}/blog" 
                                               class="w-8 h-8 bg-yellow-500 text-white rounded-full flex items-center justify-center hover:bg-yellow-600 transition-colors shadow-lg shadow-yellow-600/20">
                                                <i class="fas fa-pen-nib text-[10px]"></i>
                                            </a>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </section>
                ` : ''}
              `).join('')}
          </main>

          <!-- Footer -->
          <footer class="bg-[#0f172a] border-t border-gray-800 text-gray-600 py-12 text-center relative z-10">
              <div class="container mx-auto px-6">
                  <p class="text-sm">© 2026 ${c.env.SITE_NAME}. Made with <i class="fas fa-heart text-red-500 mx-1"></i> by Vibe Coding.</p>
              </div>
          </footer>

          <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
          <script src="/static/app.js"></script>
          <script>
              // Track page visit
              if (typeof gtag !== 'undefined') {
                  gtag('event', 'page_view', {
                      page_title: 'Movie Blogs',
                      page_location: window.location.href
                  });
              }
          </script>
      </body>
      </html>
    `);

    } catch (error) {
        console.error('Movies page error:', error);
        return c.html('<h1>Error Loading Movies</h1>', 500);
    }
});

// All Blogs Gallery Page
movies.get('/blog', async (c) => {
    try {
        const db = new DatabaseService(c.env.DB);
        let allBlogs = [];

        if (c.env.DB) {
            allBlogs = await db.getAllBlogsWithMovies();
        } else {
            // Fallback sample blogs for local development
            allBlogs = [
                {
                    id: 1,
                    title: 'Stand by Me Doraemon: A Revolutionary 3D Journey',
                    summary: 'Experience the groundbreaking 3D animation of Stand by Me Doraemon, a heartwarming tale of friendship and growth.',
                    view_count: 1250,
                    movie_title: 'Stand by Me Doraemon',
                    movie_year: 2014,
                    movie_id: 1
                },
                {
                    id: 2,
                    title: 'Antarctic Adventure: Doraemon\'s Coolest Expedition',
                    summary: 'Join Doraemon and friends on their thrilling Antarctic adventure filled with mystery and ancient secrets.',
                    view_count: 987,
                    movie_title: 'Doraemon: Antarctic Kachi Kochi',
                    movie_year: 2017,
                    movie_id: 2
                }
            ];
        }

        return c.html(`
      <!DOCTYPE html>
      <html lang="en">
      <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Doraemon Movie Blogs - ${c.env.SITE_NAME}</title>
          <meta name="description" content="AI-generated blogs about Doraemon movies. Discover insights, reviews, and analysis of every adventure!">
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
          ${c.env.GOOGLE_ANALYTICS_ID ? `
          <script async src="https://www.googletagmanager.com/gtag/js?id=${c.env.GOOGLE_ANALYTICS_ID}"></script>
          <script>
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', '${c.env.GOOGLE_ANALYTICS_ID}');
          </script>
          ` : ''}
      </head>
      <body class="bg-[#0f172a] text-gray-100 min-h-screen">
          <div class="fixed top-0 left-0 w-full h-full pointer-events-none z-0 overflow-hidden">
              <div class="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-blue-600/10 rounded-full blur-[120px]"></div>
              <div class="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-purple-600/10 rounded-full blur-[120px]"></div>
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
                              <p class="text-[10px] text-blue-400 uppercase tracking-widest font-bold">Premium Stream</p>
                          </div>
                      </a>
                      <nav class="hidden md:flex items-center space-x-8">
                          <a href="/" class="text-sm font-medium hover:text-blue-400 transition-colors">Home</a>
                          <a href="/movies" class="text-sm font-medium hover:text-blue-400 transition-colors">Archive</a>
                          <a href="/blog" class="text-white border-b-2 border-blue-500 pb-1 text-sm font-medium">Chronicles</a>
                      </nav>
                  </div>
              </div>
          </header>

          <main class="container mx-auto px-6 py-12 relative z-10">
              <!-- Hero Section -->
              <section class="text-center mb-20">
                  <div class="inline-flex items-center px-4 py-2 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-bold uppercase tracking-widest mb-6">
                      <i class="fas fa-brain mr-2"></i> Powered by DeepSeek R1
                  </div>
                  <h2 class="text-5xl md:text-7xl font-extrabold tracking-tight mb-6">
                      AI-Powered <span class="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-blue-600">Insights</span>
                  </h2>
                  <p class="text-xl text-gray-400 max-w-3xl mx-auto mb-12 leading-relaxed">
                      Deep analysis of themes, animation history, and cultural impact for every Doraemon cinematic journey. 
                      Unlock the secrets behind the magic.
                  </p>
                  
                  <!-- Blog Stats -->
                  <div class="grid grid-cols-2 md:grid-cols-3 gap-6 max-w-2xl mx-auto">
                      <div class="glass-card rounded-2xl p-6">
                          <div class="text-3xl font-black text-blue-500 mb-1">${allBlogs.length}</div>
                          <div class="text-[10px] uppercase tracking-widest font-bold text-gray-500">Blog Posts</div>
                      </div>
                      <div class="glass-card rounded-2xl p-6">
                          <div class="text-3xl font-black text-blue-500 mb-1">AI</div>
                          <div class="text-[10px] uppercase tracking-widest font-bold text-gray-500">Expertly Generated</div>
                      </div>
                      <div class="glass-card rounded-2xl p-6">
                          <div class="text-3xl font-black text-blue-500 mb-1">∞</div>
                          <div class="text-[10px] uppercase tracking-widest font-bold text-gray-500">Infinite Insights</div>
                      </div>
                  </div>
              </section>

              <!-- All Blogs Grid -->
              <section>
                  <div class="flex items-center justify-between mb-12">
                      <h3 class="text-3xl font-extrabold tracking-tight">Recent <span class="text-blue-500">Articles</span></h3>
                  </div>

                  ${allBlogs.length > 0 ? `
                  <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-10">
                      ${allBlogs.map(blog => `
                          <article class="group bg-white/5 border border-white/10 rounded-[2rem] overflow-hidden hover:bg-white/[0.08] transition-all">
                              <div class="relative aspect-video overflow-hidden">
                                  <img src="/static/default-movie.jpg" 
                                       alt="${blog.title}" 
                                       class="w-full h-full object-cover group-hover:scale-110 transition-transform duration-700">
                                  <div class="absolute inset-0 bg-gradient-to-t from-[#0f172a] via-[#0f172a]/20 to-transparent"></div>
                                  <div class="absolute top-4 right-4">
                                      <span class="bg-blue-600/90 backdrop-blur-md text-white px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest">
                                          ${blog.movie_year || 'Classic'}
                                      </span>
                                  </div>
                              </div>
                              <div class="p-8">
                                  <div class="flex items-center mb-4 text-[10px] font-bold uppercase tracking-widest text-blue-400">
                                      <i class="fas fa-robot mr-2"></i> Archive Chronicle Content
                                  </div>
                                  <h4 class="text-xl font-bold mb-3 line-clamp-2 group-hover:text-blue-400 transition-colors">${blog.title}</h4>
                                  <p class="text-sm text-gray-400 mb-6 line-clamp-3 leading-relaxed">${blog.summary}</p>
                                  <div class="flex items-center justify-between">
                                      <div class="flex items-center text-[10px] text-gray-500 uppercase font-bold tracking-widest">
                                          <i class="fas fa-eye mr-1 text-blue-500"></i> ${blog.view_count || 0} VIEWS
                                      </div>
                                      <div class="flex gap-3">
                                          <a href="/movie/${blog.movie_id}/blog" 
                                             class="w-10 h-10 bg-blue-600 text-white rounded-full flex items-center justify-center hover:bg-blue-700 transition-colors shadow-lg shadow-blue-600/20">
                                              <i class="fas fa-book-open text-xs"></i>
                                          </a>
                                          <button onclick="watchMovie(${blog.movie_id})" 
                                                  class="w-10 h-10 bg-yellow-500 text-white rounded-full flex items-center justify-center hover:bg-yellow-600 transition-colors shadow-lg shadow-yellow-600/20">
                                              <i class="fas fa-play text-xs"></i>
                                          </button>
                                      </div>
                                  </div>
                              </div>
                          </article>
                      `).join('')}
                  </div>
                  ` : `
                  <div class="text-center py-24 glass-card rounded-[3rem]">
                      <div class="w-20 h-20 bg-blue-600/10 rounded-full flex items-center justify-center mx-auto mb-6">
                        <i class="fas fa-archive text-4xl text-blue-500"></i>
                      </div>
                      <h3 class="text-2xl font-bold mb-2">No Insights Yet</h3>
                      <p class="text-gray-400">Our AI is currently analyzing movies. Check back shortly!</p>
                  </div>
                  `}
              </section>
          </main>

          <!-- Footer -->
          <footer class="bg-gray-800 text-white mt-16">
              <div class="container mx-auto px-4 py-8">
                  <div class="text-center">
                      <p class="text-gray-300">© 2024 ${c.env.SITE_NAME}. AI-powered movie insights.</p>
                  </div>
              </div>
          </footer>

          <script src="https://cdn.jsdelivr.net/npm/axios@1.6.0/dist/axios.min.js"></script>
          <script>
              function watchMovie(movieId) {
                  window.location.href = '/watch/' + movieId;
              }

              // Track page visit
              if (typeof gtag !== 'undefined') {
                  gtag('event', 'page_view', {
                      page_title: 'All Blogs',
                      page_location: window.location.href
                  });
              }
          </script>
      </body>
      </html>
    `);

    } catch (error) {
        console.error('Blog page error:', error);
        return c.html('<h1>Error Loading Blogs</h1>', 500);
    }
});

export default movies;