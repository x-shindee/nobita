// Streaming and download routes
import { Hono } from 'hono';
import type { HonoEnv, StreamRequest, StreamResponse } from '../types';
import { DatabaseService } from '../utils/database';
import { TelegramService } from '../utils/telegram';
import { getClientIP, getUserAgent } from '../utils/auth';

const streaming = new Hono<HonoEnv>();

// Check ad requirement for movie access
streaming.post('/api/check-ads/:movieId', async (c) => {
  try {
    const movieId = parseInt(c.req.param('movieId'));
    if (isNaN(movieId)) {
      return c.json({ success: false, message: 'Invalid movie ID' }, 400);
    }

    const session = c.get('session');
    if (!session) {
      return c.json({ success: false, message: 'Session required' }, 401);
    }

    const db = new DatabaseService(c.env.DB);
    const movie = await db.getMovieById(movieId);

    if (!movie || !movie.is_active) {
      return c.json({ success: false, message: 'Movie not found' }, 404);
    }

    const unlockedMovies = session.movies_unlocked ? JSON.parse(session.movies_unlocked) : [];
    const adsWatched = session.ads_watched || 0;
    const isUnlocked = unlockedMovies.includes(movieId);

    const requiredAds = 2;
    const canWatch = isUnlocked || adsWatched >= requiredAds;

    return c.json({
      success: true,
      can_watch: canWatch,
      ads_watched: adsWatched,
      ads_needed: Math.max(0, requiredAds - adsWatched),
      is_unlocked: isUnlocked
    });

  } catch (error) {
    console.error('Check ads error:', error);
    return c.json({ success: false, message: 'Failed to check ad requirements' }, 500);
  }
});

// Track ad interaction
streaming.post('/api/track-ad', async (c) => {
  try {
    const body = await c.req.json();
    const { movie_id, ad_type, interaction_type } = body;

    const session = c.get('session');
    if (!session) {
      return c.json({ success: false, message: 'Session required' }, 401);
    }

    const db = new DatabaseService(c.env.DB);

    // Record ad interaction
    await db.recordAdInteraction({
      session_id: session.session_id,
      movie_id: movie_id,
      ad_type: ad_type,
      ad_network: 'google_adsense',
      interaction_type: interaction_type
    });

    // If ad was completed, increment ads watched
    if (interaction_type === 'completion') {
      const newAdsWatched = (session.ads_watched || 0) + 1;
      const unlockedMovies = session.movies_unlocked ? JSON.parse(session.movies_unlocked) : [];

      // Check if user has watched enough ads to unlock the movie
      if (newAdsWatched >= 2 && movie_id && !unlockedMovies.includes(movie_id)) {
        unlockedMovies.push(movie_id);
      }

      await db.updateSessionAds(session.session_id, newAdsWatched, unlockedMovies);

      return c.json({
        success: true,
        ads_watched: newAdsWatched,
        movie_unlocked: unlockedMovies.includes(movie_id)
      });
    }

    return c.json({ success: true });

  } catch (error) {
    console.error('Track ad error:', error);
    return c.json({ success: false, message: 'Failed to track ad' }, 500);
  }
});

// Stream movie file
streaming.get('/api/stream/:fileId', async (c) => {
  try {
    const fileId = decodeURIComponent(c.req.param('fileId'));

    if (!fileId) {
      return new Response('File ID required', { status: 400 });
    }

    const telegram = new TelegramService(c.env.TELEGRAM_BOT_TOKEN);

    // Validate file ID format
    if (!telegram.isValidFileId(fileId)) {
      return new Response('Invalid file ID format', { status: 400 });
    }

    // Stream the file through Telegram API
    return await telegram.streamFile(fileId, c.req.raw);

  } catch (error) {
    console.error('Stream error:', error);
    return new Response('Streaming failed', { status: 500 });
  }
});

// Download movie file
streaming.get('/api/download/:fileId', async (c) => {
  try {
    const fileId = decodeURIComponent(c.req.param('fileId'));
    const filename = c.req.query('filename') || 'movie.mp4';

    if (!fileId) {
      return new Response('File ID required', { status: 400 });
    }

    const telegram = new TelegramService(c.env.TELEGRAM_BOT_TOKEN);

    // Validate file ID format
    if (!telegram.isValidFileId(fileId)) {
      return new Response('Invalid file ID format', { status: 400 });
    }

    // Get direct download URL
    const downloadUrl = await telegram.getDirectDownloadUrl(fileId);

    if (!downloadUrl) {
      return new Response('Download not available', { status: 404 });
    }

    // Fetch file and return with download headers
    const response = await fetch(downloadUrl);

    if (!response.ok) {
      return new Response('Download failed', { status: 502 });
    }

    const headers = new Headers(response.headers);
    headers.set('Content-Disposition', `attachment; filename="${filename}"`);
    headers.set('Content-Type', 'application/octet-stream');

    return new Response(response.body, {
      status: response.status,
      headers: headers
    });

  } catch (error) {
    console.error('Download error:', error);
    return new Response('Download failed', { status: 500 });
  }
});

// Movie watch page
streaming.get('/watch/:id', async (c) => {
  try {
    const movieId = parseInt(c.req.param('id'));
    if (isNaN(movieId)) {
      return c.html('<h1>Invalid Movie ID</h1>', 400);
    }

    const db = new DatabaseService(c.env.DB);
    const movie = await db.getMovieById(movieId);

    if (!movie || !movie.is_active) {
      return c.html('<h1>Movie Not Found</h1>', 404);
    }

    const characters = movie.characters ? JSON.parse(movie.characters) : [];
    const ottPlatforms = movie.ott_availability ? JSON.parse(movie.ott_availability) : [];

    // Fetch blog and related movies for content-rich page
    const blog = await db.getBlogByMovieId(movieId);
    const allMovies = await db.getAllMovies();
    const relatedMovies = allMovies
      .filter(m => m.id !== movieId && m.is_active)
      .sort(() => 0.5 - Math.random())
      .slice(0, 6);

    return c.html(`
      <!DOCTYPE html>
      <html lang="en">
      <head>
          <meta charset="UTF-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <title>Watch ${movie.title} - ${c.env.SITE_NAME}</title>
          <meta name="description" content="Watch ${movie.title} online on ${c.env.SITE_NAME}">
          <script src="https://cdn.tailwindcss.com"></script>
          <link href="https://cdn.jsdelivr.net/npm/@fortawesome/fontawesome-free@6.4.0/css/all.min.css" rel="stylesheet">
          <link href="/static/player.css" rel="stylesheet">
          <script src="https://cdn.jsdelivr.net/npm/axios/dist/axios.min.js"></script>
          <style>
            .doraemon-blue { background: linear-gradient(135deg, #1E40AF, #3B82F6); }
            .doraemon-red { background: linear-gradient(135deg, #DC2626, #EF4444); }
            .doraemon-yellow { background: linear-gradient(135deg, #D97706, #F59E0B); }
            .ad-overlay { 
              position: fixed; 
              top: 0; 
              left: 0; 
              width: 100%; 
              height: 100%; 
              background: rgba(0,0,0,0.9); 
              z-index: 9999; 
              display: flex; 
              align-items: center; 
              justify-content: center; 
            }
            .glass-card {
                background: rgba(255, 255, 255, 0.05);
                backdrop-filter: blur(10px);
                border: 1px solid rgba(255, 255, 255, 0.1);
            }
            .movie-gradient {
                background: linear-gradient(to bottom, #111827, #1F2937);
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
      <body class="movie-gradient min-h-screen text-gray-100">
          <!-- Backdrop Blur -->
          <div class="fixed inset-0 z-0 opacity-20" 
               style="background-image: url('${movie.thumbnail_url || '/static/default-movie.jpg'}'); background-size: cover; background-position: center; filter: blur(50px);">
          </div>

          <!-- Ad Overlay -->
          <div id="adOverlay" class="ad-overlay hidden">
              <div class="bg-white rounded-lg p-8 max-w-md text-center">
                  <h3 class="text-2xl font-bold text-gray-800 mb-4">Watch Ad to Continue</h3>
                  <p class="text-gray-600 mb-6">Please watch <span id="adsRemaining">2</span> ad(s) to unlock this movie.</p>
                  
                  <div id="adContainer" class="bg-gray-200 h-64 flex items-center justify-center mb-4 rounded-lg">
                      ${c.env.ADSENSE_CLIENT_ID ? `
                      <ins class="adsbygoogle"
                           style="display:block;width:300px;height:250px;"
                           data-ad-client="${c.env.ADSENSE_CLIENT_ID}"
                           data-ad-slot="${c.env.ADSENSE_SLOT_ID || ''}"></ins>
                      ` : `
                      <div class="text-gray-500">
                          <i class="fas fa-ad text-4xl mb-4"></i>
                          <p>Advertisement</p>
                          <p class="text-sm">(Demo Mode - Click to continue)</p>
                      </div>
                      `}
                  </div>
                  
                  <div class="flex space-x-4">
                      <button onclick="skipAd()" class="bg-gray-500 text-white px-4 py-2 rounded hover:bg-gray-600">
                          Skip Ad (<span id="skipTimer">5</span>s)
                      </button>
                      <button onclick="closeAd()" class="bg-blue-500 text-white px-4 py-2 rounded hover:bg-blue-600">
                          Close
                      </button>
                  </div>
              </div>
          </div>


          <!-- Content Wrapper -->
          <div class="relative z-10">
              <!-- Navigation -->
              <nav class="p-6">
                  <div class="container mx-auto flex items-center justify-between">
                      <a href="/" class="flex items-center space-x-3 group">
                          <i class="fas fa-archive text-3xl text-blue-500 group-hover:rotate-12 transition-transform"></i>
                          <span class="text-2xl font-bold tracking-tight">${c.env.SITE_NAME}</span>
                      </a>
                      <div class="flex items-center space-x-6">
                          <a href="/" class="hover:text-blue-400 transition-colors">Home</a>
                          <a href="/movies" class="hover:text-blue-400 transition-colors">All Movies</a>
                      </div>
                  </div>
              </nav>

              <main class="container mx-auto px-4 py-8 lg:py-12">
                  <div class="flex flex-col lg:flex-row gap-8">
                      <!-- Player Column -->
                      <div class="flex-grow">
                          <div id="playerContainer" class="w-full mb-8">
                  <!-- Normal Player -->
                  <div id="directPlayer" class="custom-player-container group hidden">
                      <header class="player-header">
                          <div class="flex items-center">
                              <a href="/" class="back-link"><i class="fas fa-arrow-left"></i></a>
                              <div class="title-group">
                                  <h1>${movie.title}</h1>
                                  <p>${movie.year || 'Classic'} • ${c.env.SITE_NAME}</p>
                              </div>
                          </div>
                          <div class="actions">
                              <button onclick="downloadMovie()" class="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors text-sm">
                                  <i class="fas fa-download mr-2"></i>Download
                              </button>
                              <a href="/movie/${movieId}/blog" class="bg-yellow-500 text-white px-4 py-2 rounded-lg hover:bg-yellow-600 transition-colors text-sm">
                                  <i class="fas fa-blog mr-2"></i>Blog
                              </a>
                          </div>
                      </header>
                      <video id="movieVideo" poster="${movie.thumbnail_url || '/static/default-movie.jpg'}">
                          <source src="" type="video/mp4">
                          Your browser does not support the video tag.
                      </video>
                      <div class="player-controls">
                          <div class="progress-area" id="progressArea">
                              <div class="progress-bar" id="progressBar"></div>
                          </div>
                          <div class="controls-main">
                              <div class="controls-left">
                                  <div class="play-pause-btn bell-btn" id="playPauseBtn">
                                      <i class="fas fa-play"></i>
                                  </div>
                                  <div class="time-display">
                                      <span id="currentTime">0:00</span> / <span id="duration">0:00</span>
                                  </div>
                              </div>
                              <div class="controls-right">
                                  <div class="volume-area">
                                      <i class="fas fa-volume-up"></i>
                                      <input type="range" class="volume-slider" id="volumeSlider" min="0" max="1" step="0.1" value="1">
                                  </div>
                                  <div class="cursor-pointer" id="fullscreenBtn">
                                      <i class="fas fa-expand"></i>
                                  </div>
                              </div>
                          </div>
                      </div>
                  </div>

                  <!-- Embed Player -->
                  <div id="embedPlayer" class="embed-container group hidden">
                      <header class="player-header">
                          <div class="flex items-center">
                              <a href="/" class="back-link"><i class="fas fa-arrow-left"></i></a>
                              <div class="title-group">
                                  <h1>${movie.title}</h1>
                                  <p>${movie.year || 'Classic'} • ${c.env.SITE_NAME}</p>
                              </div>
                          </div>
                      </header>
                      <iframe id="videoIframe" src="" frameborder="0" allowfullscreen></iframe>
                  </div>
                  
                  <!-- Locked State -->
                  <div id="lockedState" class="text-center text-white p-12 bg-gray-800 rounded-3xl border-4 border-yellow-400 shadow-2xl">
                      <div class="mb-6 relative inline-block">
                          <i class="fas fa-lock text-7xl text-gray-500"></i>
                          <div class="absolute -top-2 -right-2 bg-red-500 rounded-full px-2 py-1 text-xs">Locked</div>
                      </div>
                      <h2 class="text-3xl font-bold mb-4">Movie Protected by Ad-Lock</h2>
                      <p class="text-gray-400 mb-8 max-w-md mx-auto">To support the stream and watch for free, please watch 2 short ads to unlock the player.</p>
                      
                      <div class="flex items-center justify-center space-x-4 mb-8">
                          <div class="flex items-center space-x-2 bg-blue-900 bg-opacity-50 px-4 py-2 rounded-full">
                              <i class="fas fa-check-circle text-blue-400"></i>
                              <span>Watched: <span id="adsWatched">0</span>/2</span>
                          </div>
                      </div>

                      <button onclick="watchAd()" class="doraemon-blue text-white px-10 py-4 rounded-full text-xl font-bold hover:scale-105 transition-transform shadow-lg">
                          <i class="fas fa-play-circle mr-3"></i>Unlock Now
                      </button>
                  </div>
                  </div>

                  <!-- Movie Info Below Player -->
                  <div class="mt-8 space-y-8">
                      <div class="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-gray-700 pb-6">
                          <div>
                              <div class="flex flex-wrap gap-2 mb-3">
                                  <span class="bg-blue-600 text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider">Premium</span>
                                  <span class="bg-yellow-500 text-black text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider">${movie.year || 'Classic'}</span>
                                  <span class="bg-gray-700 text-[10px] px-2 py-0.5 rounded font-bold uppercase tracking-wider">${movie.rating || '8.5'} Rating</span>
                              </div>
                              <h1 class="text-3xl lg:text-5xl font-extrabold mb-2">${movie.title}</h1>
                              <p class="text-gray-400 max-w-2xl">${movie.description || 'Join Doraemon and friends on another magical adventure through time and space!'}</p>
                          </div>
                          
                          <div class="flex items-center space-x-3">
                              <button onclick="shareMovie()" class="glass-card hover:bg-white/10 p-3 rounded-xl transition-all">
                                  <i class="fas fa-share-alt mr-2 text-blue-400"></i>Share
                              </button>
                              <button onclick="likePost()" class="glass-card hover:bg-white/10 p-3 rounded-xl transition-all">
                                  <i class="fas fa-heart mr-2 text-red-500"></i>Save
                              </button>
                          </div>
                      </div>

                      <div class="grid grid-cols-1 md:grid-cols-2 gap-8">
                          <!-- Details -->
                          <div class="space-y-8">
                              <div class="glass-card rounded-2xl p-6">
                                  <h2 class="text-xl font-bold mb-4 flex items-center">
                                      <i class="fas fa-info-circle mr-3 text-blue-500"></i>About the Movie
                                  </h2>
                                  <div class="grid grid-cols-2 gap-6 text-sm">
                                      <div>
                                          <p class="text-gray-400 mb-1 font-medium">Genre</p>
                                          <p>${movie.genre || 'Adventure, Fantasy'}</p>
                                      </div>
                                      <div>
                                          <p class="text-gray-400 mb-1 font-medium">Duration</p>
                                          <p>${movie.duration_minutes || '90'} min</p>
                                      </div>
                                  </div>
                              </div>

                              <!-- From the Blog Snippet -->
                              ${blog ? `
                                <div class="glass-card rounded-2xl p-6 relative overflow-hidden group">
                                    <div class="absolute top-0 right-0 p-4">
                                        <i class="fas fa-archive text-6xl text-white/5 group-hover:text-blue-500/10 transition-colors"></i>
                                    </div>
                                    <h2 class="text-xl font-bold mb-4 flex items-center">
                                        <i class="fas fa-pen-nib mr-3 text-yellow-500"></i>From the AI Blog
                                    </h2>
                                    <h3 class="font-bold text-gray-200 mb-2 truncate">${blog.title}</h3>
                                    <p class="text-gray-400 text-sm line-clamp-3 mb-4 leading-relaxed">${blog.summary}</p>
                                    <a href="/movie/${movie.id}/blog" class="inline-flex items-center text-blue-400 hover:text-blue-300 font-medium group text-sm">
                                        Read Full Blog Post <i class="fas fa-arrow-right ml-2 group-hover:translate-x-1 transition-transform"></i>
                                    </a>
                                </div>
                              ` : ''}
                          </div>

                          <!-- Cast/Characters -->
                          <div class="space-y-6">
                              <div class="glass-card rounded-2xl p-6">
                                  <h2 class="text-xl font-bold mb-4 flex items-center">
                                      <i class="fas fa-users mr-3 text-red-500"></i>Main Cast
                                  </h2>
                                  <div class="space-y-3">
                                      ${characters.length > 0 ? characters.map((char: string) => `
                                          <div class="flex items-center space-x-3 p-2 rounded-lg hover:bg-white/5">
                                              <div class="w-8 h-8 rounded-full bg-blue-500 flex items-center justify-center font-bold text-xs">
                                                  ${char.charAt(0)}
                                              </div>
                                              <span class="text-sm font-medium">${char}</span>
                                          </div>
                                      `).join('') : `
                                          <p class="text-gray-500 text-sm italic py-2">Doraemon, Nobita & Friends</p>
                                      `}
                                  </div>
                              </div>
                          </div>
                      </div>
                  </div>
              </div>

              <!-- Related Sidebar -->
              <aside class="w-full lg:w-96 space-y-6">
                  <h2 class="text-xl font-bold flex items-center text-gray-200">
                      <i class="fas fa-clapperboard mr-3 text-blue-500"></i>More Adventures
                  </h2>
                  <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-4">
                      ${relatedMovies.map(rm => `
                          <a href="/watch/${rm.id}" class="flex gap-4 p-3 glass-card rounded-xl hover:translate-x-1 transition-all group">
                              <div class="w-24 h-32 flex-shrink-0 overflow-hidden rounded-lg">
                                  <img src="${rm.thumbnail_url || '/static/default-movie.jpg'}" 
                                       alt="${rm.title}" 
                                       class="w-full h-full object-cover group-hover:scale-110 transition-transform duration-500">
                              </div>
                              <div class="flex flex-col justify-center min-w-0">
                                  <h3 class="text-sm font-bold truncate group-hover:text-blue-400 transition-colors">${rm.title}</h3>
                                  <p class="text-xs text-gray-400 mt-1">${rm.year || 'Classic'}</p>
                                  <div class="flex items-center text-[10px] text-yellow-500 mt-1">
                                      <i class="fas fa-star mr-1"></i> ${rm.rating || '8.2'}
                                  </div>
                              </div>
                          </a>
                      `).join('')}
                  </div>
              </aside>
          </div>
      </main>

      <!-- Footer -->
      <footer class="bg-black/40 border-t border-gray-800 pt-16 pb-12 mt-20 relative z-10">
          <div class="container mx-auto px-6">
              <div class="flex flex-col md:flex-row justify-between items-start gap-12 mb-12">
                  <div class="max-w-sm">
                      <div class="flex items-center space-x-3 mb-6">
                          <div class="w-8 h-8 bg-blue-600 rounded-lg flex items-center justify-center">
                              <i class="fas fa-fingerprint text-sm text-white"></i>
                          </div>
                          <span class="text-xl font-bold text-white tracking-tight">${c.env.SITE_NAME}</span>
                      </div>
                      <p class="text-xs text-gray-500 leading-relaxed">
                          Streaming premium Doraemon content with AI-driven content generation. Experience the adventures in theater mode.
                      </p>
                  </div>
                  
                  <div class="flex flex-col md:flex-row gap-12 text-sm">
                      <div class="space-y-4">
                          <p class="text-white font-bold uppercase tracking-widest text-[10px]">Portal</p>
                          <ul class="space-y-2 text-gray-500">
                              <li><a href="/" class="hover:text-blue-400 transition-colors">Home</a></li>
                              <li><a href="/movies" class="hover:text-blue-400 transition-colors">All Movies</a></li>
                              <li><a href="/blog" class="hover:text-blue-400 transition-colors">Blog</a></li>
                          </ul>
                      </div>
                      
                      <div class="space-y-4">
                          <p class="text-white font-bold uppercase tracking-widest text-[10px]">Developer</p>
                          <div class="inline-flex items-center bg-yellow-500/5 border border-yellow-500/20 rounded-xl px-3 py-2">
                              <div class="w-8 h-8 bg-gradient-to-tr from-yellow-500 to-yellow-600 rounded-lg flex items-center justify-center text-black">
                                  <i class="fas fa-crown text-[10px]"></i>
                              </div>
                              <div class="ml-3">
                                  <p class="text-[8px] uppercase tracking-widest font-black text-yellow-500 leading-none mb-1">VJ Verified</p>
                                  <p class="text-xs font-bold text-white">VJ <i class="fas fa-check-circle ml-1 text-[8px] text-blue-400"></i></p>
                              </div>
                          </div>
                      </div>
                  </div>
              </div>
              
              <div class="pt-8 border-t border-gray-800 flex flex-col md:flex-row justify-between items-center gap-4">
                  <p class="text-[10px] text-gray-600">&copy; 2026 ${c.env.SITE_NAME}. Made by Vibe Coding.</p>
                  <div class="flex gap-4 text-gray-500">
                      <a href="#" class="hover:text-white transition-colors"><i class="fab fa-twitter"></i></a>
                      <a href="#" class="hover:text-white transition-colors"><i class="fab fa-discord"></i></a>
                  </div>
              </div>
          </div>
      </footer>
  </div>

          <script>
              const movieId = ${movieId};
              const movieTitle = "${movie.title}";
              let videoSourceType = "${movie.video_source_type || 'direct'}";
              let videoUrl = "${movie.video_url || ''}";
              const downloadUrl = "${movie.download_url || ''}";
              const fileId = "${movie.telegram_file_id || ''}";
              
              // Smart Embed: Extract URL if full iframe tag is provided
              if (videoSourceType === 'embed' && videoUrl.includes('<iframe')) {
                  const srcMatch = videoUrl.match(/src="([^"]+)"/);
                  if (srcMatch) videoUrl = srcMatch[1];
              }
              
              let adsWatchedCount = 0;
              let skipTimer = null;
              let skipCountdown = 5;

              // Session Management
              function getSessionId() {
                  let id = localStorage.getItem('session_id');
                  if (!id) {
                      id = 'sess_' + Math.random().toString(36).substring(2, 15);
                      localStorage.setItem('session_id', id);
                  }
                  return id;
              }

              // Configure axios to always send the Session ID
              axios.defaults.headers.common['X-Session-ID'] = getSessionId();

              async function init() {
                  try {
                      // Initial ad requirement check
                      const response = await axios.post('/api/check-ads/' + movieId);
                      const data = response.data;
                      
                      if (data.success) {
                          adsWatchedCount = data.ads_watched;
                          document.getElementById('adsWatched').textContent = adsWatchedCount;
                          document.getElementById('adsRemaining').textContent = 2 - adsWatchedCount;
                          
                          if (data.can_watch) {
                              unlockMovie();
                          }
                      }
                  } catch (error) {
                      console.error('Init error:', error);
                  }
              }

              function watchAd() {
                  if (adsWatchedCount >= 2) {
                      unlockMovie();
                      return;
                  }
                  document.getElementById('adOverlay').classList.remove('hidden');
                  trackAd('impression');
                  
                  skipCountdown = 5;
                  updateSkipTimer();
                  if (skipTimer) clearInterval(skipTimer);
                  
                  skipTimer = setInterval(() => {
                      skipCountdown--;
                      updateSkipTimer();
                      if (skipCountdown <= 0) {
                          clearInterval(skipTimer);
                      }
                  }, 1000);
                  
                  ${c.env.ADSENSE_CLIENT_ID ? `
                  (adsbygoogle = window.adsbygoogle || []).push({});
                  ` : `
                  setTimeout(() => { if(skipCountdown <= 0) skipAd(); }, 5000);
                  `}
              }

              function updateSkipTimer() {
                  const button = document.querySelector('button[onclick="skipAd()"]');
                  const timer = document.getElementById('skipTimer');
                  
                  if (skipCountdown > 0) {
                      timer.textContent = skipCountdown;
                      button.disabled = true;
                      button.classList.add('opacity-50');
                  } else {
                      timer.textContent = '0';
                      button.disabled = false;
                      button.classList.remove('opacity-50');
                      button.textContent = 'Continue';
                  }
              }

              async function skipAd() {
                  if (skipCountdown > 0) return;
                  
                  try {
                      const response = await axios.post('/api/track-ad', {
                          movie_id: movieId,
                          ad_type: 'watch_unlock',
                          interaction_type: 'completion'
                      });
                      
                      if (response.data.success) {
                          adsWatchedCount = response.data.ads_watched;
                          document.getElementById('adsWatched').textContent = adsWatchedCount;
                          
                          if (response.data.movie_unlocked || adsWatchedCount >= 2) {
                              closeAd();
                              unlockMovie();
                          } else {
                              closeAd();
                              document.getElementById('adsRemaining').textContent = 2 - adsWatchedCount;
                          }
                      }
                  } catch (error) {
                      console.error('Track ad error:', error);
                      closeAd();
                  }
              }

              function closeAd() {
                  document.getElementById('adOverlay').classList.add('hidden');
                  if (skipTimer) clearInterval(skipTimer);
              }

              function unlockMovie() {
                  document.getElementById('lockedState').style.display = 'none';
                  
                  if (videoSourceType === 'embed' && videoUrl) {
                      const player = document.getElementById('embedPlayer');
                      player.classList.remove('hidden');
                      document.getElementById('videoIframe').src = videoUrl;
                  } else {
                      const player = document.getElementById('directPlayer');
                      player.classList.remove('hidden');
                      const video = document.getElementById('movieVideo');
                      const source = video.querySelector('source');
                      
                      // Use new video_url or fallback to legacy stream API
                      source.src = videoUrl || ('/api/stream/' + encodeURIComponent(fileId));
                      video.load();
                      initCustomControls(video);
                  }
                  
                  trackEvent('movie_view', 'movie', movieId);
              }

              function initCustomControls(video) {
                  const playPauseBtn = document.getElementById('playPauseBtn');
                  const progressBar = document.getElementById('progressBar');
                  const progressArea = document.getElementById('progressArea');
                  const currentTimeEl = document.getElementById('currentTime');
                  const durationEl = document.getElementById('duration');
                  const volumeSlider = document.getElementById('volumeSlider');
                  const fullscreenBtn = document.getElementById('fullscreenBtn');

                  playPauseBtn.onclick = () => {
                      if (video.paused) {
                          video.play();
                          playPauseBtn.innerHTML = '<i class="fas fa-pause"></i>';
                      } else {
                          video.pause();
                          playPauseBtn.innerHTML = '<i class="fas fa-play"></i>';
                      }
                  };

                  video.ontimeupdate = () => {
                      const percent = (video.currentTime / video.duration) * 100;
                      progressBar.style.width = percent + '%';
                      currentTimeEl.textContent = formatTime(video.currentTime);
                  };

                  video.onloadedmetadata = () => {
                      durationEl.textContent = formatTime(video.duration);
                  };

                  progressArea.onclick = (e) => {
                      const width = progressArea.clientWidth;
                      const clickX = e.offsetX;
                      video.currentTime = (clickX / width) * video.duration;
                  };

                  volumeSlider.oninput = () => {
                      video.volume = volumeSlider.value;
                  };

                  fullscreenBtn.onclick = () => {
                      if (video.requestFullscreen) video.requestFullscreen();
                      else if (video.webkitRequestFullscreen) video.webkitRequestFullscreen();
                  };
              }

              function formatTime(seconds) {
                  const m = Math.floor(seconds / 60);
                  const s = Math.floor(seconds % 60);
                  return m + ":" + (s < 10 ? "0" + s : s);
              }

              // Auto-hide UI logic
              let uiTimeout;
              function resetUITimer() {
                  const containers = document.querySelectorAll('.custom-player-container, .embed-container');
                  containers.forEach(container => container.classList.add('show-ui'));
                  
                  clearTimeout(uiTimeout);
                  uiTimeout = setTimeout(() => {
                      containers.forEach(container => container.classList.remove('show-ui'));
                  }, 3000); // Hide after 3 seconds of no movement
              }

              document.addEventListener('mousemove', resetUITimer);
              document.addEventListener('mousedown', resetUITimer);
              document.addEventListener('touchstart', resetUITimer);

              async function downloadMovie() {
                  if (adsWatchedCount < 2) {
                      alert('Please watch 2 ads before downloading');
                      return;
                  }
                  
                  trackEvent('download', 'movie', movieId);
                  
                  if (downloadUrl) {
                      window.open(downloadUrl, '_blank');
                  } else if (fileId) {
                      const dl = '/api/download/' + encodeURIComponent(fileId) + '?filename=' + encodeURIComponent(movieTitle + ".mp4");
                      window.open(dl, '_blank');
                  } else {
                      alert('Download not available for this source.');
                  }
              }

              async function trackAd(interactionType) {
                  try {
                      await axios.post('/api/track-ad', {
                          movie_id: movieId,
                          ad_type: 'watch_unlock',
                          interaction_type: interactionType
                      });
                  } catch (error) { console.error(error); }
              }

              async function trackEvent(eventType, entityType, entityId) {
                  try {
                      await axios.post('/api/analytics/track', {
                          event_type: eventType,
                          entity_type: entityType,
                          entity_id: entityId
                      });
                  } catch (error) { console.error(error); }
              }

              init();
          </script>
      </body>
      </html>
    `);

  } catch (error) {
    console.error('Watch page error:', error);
    return c.html('<h1>Error Loading Movie</h1>', 500);
  }
});

// Analytics tracking endpoint
streaming.post('/api/analytics/track', async (c) => {
  try {
    const body = await c.req.json();
    const { event_type, entity_type, entity_id, additional_data } = body;

    const session = c.get('session');
    if (!session) {
      return c.json({ success: false, message: 'Session required' }, 401);
    }

    const db = new DatabaseService(c.env.DB);

    await db.recordAnalytic({
      event_type: event_type,
      entity_type: entity_type || undefined,
      entity_id: entity_id || undefined,
      session_id: session.session_id,
      ip_address: getClientIP(c.req.raw),
      user_agent: getUserAgent(c.req.raw),
      referrer: c.req.header('Referer') || undefined,
      additional_data: additional_data ? JSON.stringify(additional_data) : undefined
    });

    // Update movie counters if needed
    if (event_type === 'movie_view' && entity_id) {
      await db.incrementMovieViews(entity_id);
    } else if (event_type === 'download' && entity_id) {
      await db.incrementMovieDownloads(entity_id);
    }

    return c.json({ success: true });

  } catch (error) {
    console.error('Analytics track error:', error);
    return c.json({ success: false, message: 'Failed to track analytics' }, 500);
  }
});

export default streaming;