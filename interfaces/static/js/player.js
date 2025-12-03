// =============================================================================
// SIMPLE SEGMENT-BASED PLAYER WITH CLEAR NETWORK VISIBILITY
// =============================================================================

const CONFIG = {
    BUFFER_SIZE: window.BUFFER_SIZE || 5,
    BANDWIDTH_CHECK_INTERVAL: 5000,
    QUALITY_SWITCH_HYSTERESIS: 3000,
};

console.log(`%c🎬 Player initialized with buffer size: ${CONFIG.BUFFER_SIZE} segments`,
    'background: #667eea; color: white; font-weight: bold; padding: 8px; border-radius: 4px;');

// =============================================================================
// DOM ELEMENTS
// =============================================================================

const pathParts = window.location.pathname.split('/');
const videoId = pathParts[pathParts.length - 1].split('?')[0];

const video = document.getElementById('videoPlayer');
const playPauseBtn = document.getElementById('playPauseBtn');
const progressBar = document.getElementById('progressBar');
const progressFilled = document.getElementById('progressFilled');
const currentTimeEl = document.getElementById('currentTime');
const durationEl = document.getElementById('duration');
const volumeSlider = document.getElementById('volumeSlider');
const volumeFilled = document.getElementById('volumeFilled');
const muteBtn = document.getElementById('muteBtn');
const fullscreenBtn = document.getElementById('fullscreenBtn');
const videoContainer = document.getElementById('videoContainer');
const controls = document.getElementById('controls');
const rewindBtn = document.getElementById('rewindBtn');
const forwardBtn = document.getElementById('forwardBtn');
const settingsBtn = document.getElementById('settingsBtn');
const qualitySelector = document.getElementById('qualitySelector');
const loadingSpinner = document.getElementById('loadingSpinner');
const qualityGrid = document.getElementById('qualityGrid');
const videoIdDisplay = document.getElementById('videoIdDisplay');
const videoResolution = document.getElementById('videoResolution');
const downloadBtn = document.getElementById('downloadBtn');
const likeBtn = document.getElementById('likeBtn');
const shareBtn = document.getElementById('shareBtn');
const saveBtn = document.getElementById('saveBtn');

// =============================================================================
// STATE MANAGEMENT
// =============================================================================

const state = {
    masterPlaylist: null,
    currentPlaylist: null,
    currentResolution: null,
    currentSegmentIndex: 0,
    totalDuration: 0,
    isBuffering: false,
    autoQualityEnabled: true,
    lastQualitySwitch: 0,
    downloadStats: [],
    lastBandwidthCheck: Date.now(),
    bufferQueue: [],
    accumulatedTime: 0,
    controlsTimeout: null,
    isPlaying: false,
};

// =============================================================================
// INITIALIZATION
// =============================================================================

async function initPlayer() {
    try {
        showLoading(true);

        console.log(`%c🔍 Loading master playlist for video: ${videoId}`,
            'background: #22c55e; color: white; font-weight: bold; padding: 6px;');

        const response = await fetch(`/playlist/${videoId}/master`);
        if (!response.ok) {
            throw new Error(`Failed to load master playlist: ${response.status}`);
        }

        state.masterPlaylist = await response.json();
        console.log('✅ Master playlist loaded:', state.masterPlaylist);

        videoIdDisplay.textContent = videoId;
        populateQualityOptions();
        populateQualityBadges();

        // Start with lowest quality
        const defaultResolution = state.masterPlaylist.resolutions[0].name;
        await switchQuality(defaultResolution);

        showLoading(false);

        // Enable ABR after 2 seconds
        setTimeout(() => {
            if (state.autoQualityEnabled) {
                checkAndSwitchQuality();
            }
        }, 2000);

    } catch (error) {
        console.error('❌ Error initializing player:', error);
        showError('Failed to load video. Please refresh the page.');
    }
}

// =============================================================================
// QUALITY MANAGEMENT
// =============================================================================

function populateQualityOptions() {
    qualitySelector.innerHTML = '';

    // AUTO option
    const autoButton = document.createElement('button');
    autoButton.className = 'quality-option' + (state.autoQualityEnabled ? ' active' : '');
    autoButton.textContent = 'AUTO';
    autoButton.dataset.resolution = 'auto';
    autoButton.addEventListener('click', () => {
        state.autoQualityEnabled = true;
        updateActiveQualityUI('auto');
        qualitySelector.classList.remove('show');
        checkAndSwitchQuality();
    });
    qualitySelector.appendChild(autoButton);

    // Manual quality options
    state.masterPlaylist.resolutions.forEach((res) => {
        const button = document.createElement('button');
        button.className = 'quality-option';
        button.textContent = res.name.toUpperCase();
        button.dataset.resolution = res.name;
        button.addEventListener('click', () => {
            state.autoQualityEnabled = false;
            if (res.name !== state.currentResolution) {
                switchQuality(res.name);
            }
            updateActiveQualityUI(res.name);
            qualitySelector.classList.remove('show');
        });
        qualitySelector.appendChild(button);
    });
}

function populateQualityBadges() {
    qualityGrid.innerHTML = '';

    state.masterPlaylist.resolutions.forEach((res, index) => {
        const badge = document.createElement('div');
        badge.className = 'quality-badge' + (index === 0 ? ' active' : '');
        badge.dataset.resolution = res.name;

        const name = document.createElement('div');
        name.className = 'quality-name';
        name.textContent = res.name.toUpperCase();

        const size = document.createElement('div');
        size.className = 'quality-size';
        size.textContent = res.bitrate || 'Original';

        badge.appendChild(name);
        badge.appendChild(size);

        badge.addEventListener('click', () => {
            state.autoQualityEnabled = false;
            if (res.name !== state.currentResolution) {
                switchQuality(res.name);
            }
            updateActiveQualityUI(res.name);
        });

        qualityGrid.appendChild(badge);
    });
}

function updateActiveQualityUI(resolution) {
    // Update quality selector
    document.querySelectorAll('.quality-option').forEach(opt => {
        opt.classList.toggle('active', opt.dataset.resolution === resolution);
    });

    // Update quality badges
    document.querySelectorAll('.quality-badge').forEach(badge => {
        badge.classList.toggle('active', badge.dataset.resolution === resolution);
    });

    // Update resolution display
    if (resolution === 'auto') {
        videoResolution.textContent = `AUTO (${state.currentResolution ? state.currentResolution.toUpperCase() : 'N/A'})`;
    } else {
        videoResolution.textContent = resolution.toUpperCase();
    }
}

async function switchQuality(resolution) {
    console.log(`%c🎬 Switching quality to: ${resolution}`,
        'background: #3b82f6; color: white; font-weight: bold; padding: 6px;');

    const timeSinceLastSwitch = Date.now() - state.lastQualitySwitch;
    if (timeSinceLastSwitch < CONFIG.QUALITY_SWITCH_HYSTERESIS) {
        console.log('⏳ Quality switch too soon, waiting...');
        return;
    }

    state.lastQualitySwitch = Date.now();
    const wasPlaying = state.isPlaying;

    state.currentResolution = resolution;
    showLoading(true);

    try {
        console.log(`%c🌐 HTTP REQUEST: /playlist/${videoId}/${resolution}`,
            'background: #10b981; color: white; font-weight: bold; padding: 6px;');

        const response = await fetch(`/playlist/${videoId}/${resolution}`);
        if (!response.ok) {
            throw new Error(`Failed to load playlist: ${response.status}`);
        }

        state.currentPlaylist = await response.json();
        console.log('✅ Playlist loaded:', state.currentPlaylist);

        state.totalDuration = state.currentPlaylist.total_duration;
        durationEl.textContent = formatTime(state.totalDuration);

        // Calculate starting segment
        state.currentSegmentIndex = calculateSegmentIndexFromTime(state.accumulatedTime);

        // Load buffer
        loadBufferQueue();

        // Play first segment
        playCurrentSegment();

        if (wasPlaying) {
            video.play().catch(e => console.log('Autoplay prevented:', e));
        }

        showLoading(false);
        updateActiveQualityUI(state.autoQualityEnabled ? 'auto' : resolution);

    } catch (error) {
        console.error('❌ Error switching quality:', error);
        showLoading(false);
        showError('Failed to switch quality');
    }
}

function calculateSegmentIndexFromTime(time) {
    if (!state.currentPlaylist || !state.currentPlaylist.segments) {
        return 0;
    }

    let cumulativeTime = 0;
    for (let i = 0; i < state.currentPlaylist.segments.length; i++) {
        cumulativeTime += state.currentPlaylist.segments[i].duration;
        if (cumulativeTime > time) {
            return i;
        }
    }

    return Math.max(0, state.currentPlaylist.segments.length - 1);
}

// =============================================================================
// SEGMENT PLAYBACK - CREATES VISIBLE HTTP REQUESTS
// =============================================================================

function loadBufferQueue() {
    state.bufferQueue = [];

    for (let i = 0; i < CONFIG.BUFFER_SIZE; i++) {
        const idx = state.currentSegmentIndex + i;
        if (idx < state.currentPlaylist.segments.length) {
            state.bufferQueue.push(state.currentPlaylist.segments[idx].url);
        }
    }

    console.log(`📦 Buffer queue loaded: ${state.bufferQueue.length} segments ready`);
}

function playCurrentSegment() {
    if (!state.bufferQueue.length || state.currentSegmentIndex >= state.currentPlaylist.segments.length) {
        console.log('✅ Playback complete - all segments played');
        state.isPlaying = false;
        return;
    }

    const segmentUrl = state.bufferQueue[0];
    const segment = state.currentPlaylist.segments[state.currentSegmentIndex];

    console.log(`%c🎥 Playing segment ${state.currentSegmentIndex + 1}/${state.currentPlaylist.segments.length}`,
        'background: #8b5cf6; color: white; font-weight: bold; padding: 6px;');
    console.log(`%c🌐 NETWORK REQUEST: ${segmentUrl}`,
        'background: #f59e0b; color: white; font-weight: bold; padding: 6px;');

    // THIS CREATES THE VISIBLE HTTP REQUEST IN NETWORK TAB
    video.src = segmentUrl;

    // Track download time for bandwidth calculation
    const startTime = performance.now();

    video.onloadeddata = () => {
        const downloadTime = performance.now() - startTime;
        if (segment.size) {
            const bandwidth = (segment.size * 8) / (downloadTime / 1000);
            state.downloadStats.push({
                time: Date.now(),
                bandwidth: bandwidth,
                resolution: state.currentResolution
            });

            if (state.downloadStats.length > 10) {
                state.downloadStats.shift();
            }

            console.log(`✓ Downloaded in ${downloadTime.toFixed(0)}ms at ${(bandwidth / 1000000).toFixed(2)} Mbps`);
        }
    };
}

// =============================================================================
// VIDEO EVENT HANDLERS
// =============================================================================

video.addEventListener('ended', () => {
    console.log('⏭️ Segment ended, moving to next');

    // Track accumulated time
    if (state.currentPlaylist.segments[state.currentSegmentIndex]) {
        state.accumulatedTime += state.currentPlaylist.segments[state.currentSegmentIndex].duration;
    }

    state.currentSegmentIndex++;

    if (state.currentSegmentIndex >= state.currentPlaylist.segments.length) {
        console.log('✅ All segments completed');
        state.isPlaying = false;
        return;
    }

    // Update buffer queue
    state.bufferQueue.shift();

    const nextBufferIndex = state.currentSegmentIndex + CONFIG.BUFFER_SIZE - 1;
    if (nextBufferIndex < state.currentPlaylist.segments.length) {
        state.bufferQueue.push(state.currentPlaylist.segments[nextBufferIndex].url);
    }

    playCurrentSegment();

    // Check for quality switch
    if (state.autoQualityEnabled && Date.now() - state.lastBandwidthCheck > CONFIG.BANDWIDTH_CHECK_INTERVAL) {
        state.lastBandwidthCheck = Date.now();
        checkAndSwitchQuality();
    }
});

video.addEventListener('timeupdate', () => {
    const segmentDuration = state.currentPlaylist.segments[state.currentSegmentIndex]?.duration || 0;
    const totalProgress = (state.accumulatedTime + video.currentTime) / state.totalDuration;
    progressFilled.style.width = (totalProgress * 100) + '%';
    currentTimeEl.textContent = formatTime(state.accumulatedTime + video.currentTime);
});

video.addEventListener('waiting', () => {
    showLoading(true);
    console.log('⏳ Buffering...');
});

video.addEventListener('playing', () => {
    showLoading(false);
    state.isPlaying = true;
    console.log('▶️ Playing');
});

video.addEventListener('play', () => {
    playPauseBtn.textContent = '⏸';
    state.isPlaying = true;
});

video.addEventListener('pause', () => {
    playPauseBtn.textContent = '▶';
    state.isPlaying = false;
});

video.addEventListener('error', (e) => {
    console.error('❌ Video error:', video.error);
    showLoading(false);
    showError('Video playback error');
});

// =============================================================================
// ADAPTIVE BITRATE
// =============================================================================

function checkAndSwitchQuality() {
    if (!state.autoQualityEnabled || state.downloadStats.length < 3) {
        return;
    }

    const recentStats = state.downloadStats.slice(-5);
    const bandwidths = recentStats.map(stat => stat.bandwidth);
    const avgBandwidth = bandwidths.reduce((sum, bw) => sum + bw, 0) / bandwidths.length;

    console.log(`📊 Average bandwidth: ${(avgBandwidth / 1000000).toFixed(2)} Mbps`);

    const safeBandwidth = avgBandwidth * 0.8;

    let bestResolution = null;
    let highestBandwidth = 0;

    for (const res of state.masterPlaylist.resolutions) {
        if (res.bandwidth && res.bandwidth <= safeBandwidth && res.bandwidth > highestBandwidth) {
            bestResolution = res.name;
            highestBandwidth = res.bandwidth;
        }
    }

    if (!bestResolution && state.masterPlaylist.resolutions.length > 0) {
        bestResolution = state.masterPlaylist.resolutions[0].name;
    }

    if (bestResolution && bestResolution !== state.currentResolution) {
        const currentBandwidth = state.masterPlaylist.resolutions.find(r => r.name === state.currentResolution)?.bandwidth || 0;
        const newBandwidth = state.masterPlaylist.resolutions.find(r => r.name === bestResolution)?.bandwidth || 0;
        const bandwidthDiff = Math.abs(newBandwidth - currentBandwidth) / Math.max(currentBandwidth, 1);

        if (bandwidthDiff > 0.2) {
            console.log(`🔄 Auto-switching quality: ${state.currentResolution} → ${bestResolution}`);
            switchQuality(bestResolution);
        }
    }
}

// =============================================================================
// UI CONTROLS
// =============================================================================

function togglePlay() {
    if (video.paused) {
        video.play();
    } else {
        video.pause();
    }
}

function formatTime(seconds) {
    if (isNaN(seconds)) return '0:00';
    const hours = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);
    if (hours > 0) {
        return `${hours}:${mins < 10 ? '0' : ''}${mins}:${secs < 10 ? '0' : ''}${secs}`;
    }
    return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function showLoading(show) {
    if (show) {
        loadingSpinner.classList.add('show');
    } else {
        loadingSpinner.classList.remove('show');
    }
}

function showError(message, duration = 5000) {
    const errorDiv = document.createElement('div');
    errorDiv.style.cssText = `
        position: fixed; top: 20px; right: 20px;
        background: rgba(220, 38, 38, 0.95); color: white;
        padding: 15px 20px; border-radius: 10px;
        font-weight: 500; z-index: 1000;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
    `;
    errorDiv.textContent = message;
    document.body.appendChild(errorDiv);
    setTimeout(() => errorDiv.remove(), duration);
}

function updateMuteIcon() {
    if (video.volume === 0 || video.muted) {
        muteBtn.textContent = '🔇';
    } else if (video.volume < 0.5) {
        muteBtn.textContent = '🔉';
    } else {
        muteBtn.textContent = '🔊';
    }
}

// =============================================================================
// EVENT LISTENERS
// =============================================================================

playPauseBtn.addEventListener('click', togglePlay);
video.addEventListener('click', togglePlay);

progressBar.addEventListener('click', (e) => {
    const rect = progressBar.getBoundingClientRect();
    const percent = (e.clientX - rect.left) / rect.width;
    const targetTime = percent * state.totalDuration;

    const targetSegmentIndex = calculateSegmentIndexFromTime(targetTime);
    const timeBeforeSegment = state.currentPlaylist.segments
        .slice(0, targetSegmentIndex)
        .reduce((sum, seg) => sum + seg.duration, 0);

    state.currentSegmentIndex = targetSegmentIndex;
    state.accumulatedTime = timeBeforeSegment;

    loadBufferQueue();
    playCurrentSegment();

    video.currentTime = targetTime - timeBeforeSegment;
});

volumeSlider.addEventListener('click', (e) => {
    const rect = volumeSlider.getBoundingClientRect();
    const percent = (e.clientX - rect.left) / rect.width;
    video.volume = percent;
    volumeFilled.style.width = (percent * 100) + '%';
    updateMuteIcon();
});

muteBtn.addEventListener('click', () => {
    video.muted = !video.muted;
    updateMuteIcon();
});

rewindBtn.addEventListener('click', () => {
    const segmentDuration = state.currentPlaylist.segments[state.currentSegmentIndex]?.duration || 0;
    if (video.currentTime > 10) {
        video.currentTime = Math.max(0, video.currentTime - 10);
    } else if (state.currentSegmentIndex > 0) {
        // Go to previous segment
        state.accumulatedTime -= state.currentPlaylist.segments[state.currentSegmentIndex - 1].duration;
        state.currentSegmentIndex--;
        loadBufferQueue();
        playCurrentSegment();
        video.currentTime = state.currentPlaylist.segments[state.currentSegmentIndex].duration - 5;
    }
});

forwardBtn.addEventListener('click', () => {
    const segmentDuration = state.currentPlaylist.segments[state.currentSegmentIndex]?.duration || 0;
    if (video.currentTime + 10 < segmentDuration) {
        video.currentTime += 10;
    } else {
        video.dispatchEvent(new Event('ended'));
    }
});

fullscreenBtn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
        videoContainer.requestFullscreen();
    } else {
        document.exitFullscreen();
    }
});

settingsBtn.addEventListener('click', () => {
    qualitySelector.classList.toggle('show');
});

document.addEventListener('click', (e) => {
    if (!settingsBtn.contains(e.target) && !qualitySelector.contains(e.target)) {
        qualitySelector.classList.remove('show');
    }
});

downloadBtn.addEventListener('click', () => {
    if (state.currentResolution) {
        window.location.href = `/video/${videoId}/${state.currentResolution}/download`;
    }
});

likeBtn.addEventListener('click', () => {
    likeBtn.classList.toggle('active');
});

shareBtn.addEventListener('click', () => {
    const shareUrl = window.location.href;
    if (navigator.share) {
        navigator.share({
            title: 'Check out this video',
            url: shareUrl
        }).catch(err => console.log('Error sharing:', err));
    } else {
        navigator.clipboard.writeText(shareUrl).then(() => {
            const originalText = shareBtn.innerHTML;
            shareBtn.innerHTML = '<span class="action-icon">✓</span><span>Copied!</span>';
            setTimeout(() => {
                shareBtn.innerHTML = originalText;
            }, 2000);
        });
    }
});

saveBtn.addEventListener('click', () => {
    saveBtn.classList.toggle('active');
    const isSaved = saveBtn.classList.contains('active');
    const icon = saveBtn.querySelector('.action-icon');
    icon.textContent = isSaved ? '✓' : '💾';
});

// Controls visibility
videoContainer.addEventListener('mousemove', () => {
    controls.classList.add('show');
    clearTimeout(state.controlsTimeout);
    state.controlsTimeout = setTimeout(() => {
        if (!video.paused) {
            controls.classList.remove('show');
        }
    }, 3000);
});

// Keyboard shortcuts
document.addEventListener('keydown', (e) => {
    if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
    } else if (e.code === 'ArrowLeft') {
        rewindBtn.click();
    } else if (e.code === 'ArrowRight') {
        forwardBtn.click();
    } else if (e.code === 'KeyF') {
        fullscreenBtn.click();
    } else if (e.code === 'KeyM') {
        muteBtn.click();
    }
});


// =============================================================================
// START PLAYER
// =============================================================================

initPlayer();