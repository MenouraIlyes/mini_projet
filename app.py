from flask import Flask, Response, request, render_template, jsonify, send_from_directory
import glob
import os
import uuid
import subprocess
import threading
import json
from pathlib import Path
import logging
from flask_cors import CORS


# For debugging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__, template_folder='interfaces', static_folder='interfaces/static')

# =============================================================================
# CONFIGURATION
# =============================================================================

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_FOLDER = os.path.join(BASE_DIR, 'uploads')
SEGMENTS_FOLDER = os.path.join(BASE_DIR, 'segments')
ALLOWED_EXTENSIONS = {'.mp4', '.avi', '.mov', '.mkv', '.webm'}
HLS_TIME = 10  # Default segment duration in seconds

# Resolution configurations with bandwidth requirements
RESOLUTIONS = [
    {'scale': '854:480', 'bitrate': '1000k', 'name': '480p', 'bandwidth': 1000000},
    {'scale': '1280:720', 'bitrate': '2500k', 'name': '720p', 'bandwidth': 2500000},
    {'scale': '1920:1080', 'bitrate': '5000k', 'name': '1080p', 'bandwidth': 5000000},
    {'scale': '3840:2160', 'bitrate': '15000k', 'name': '4k', 'bandwidth': 15000000},
]

# =============================================================================
# INITIALIZATION
# =============================================================================

def init_directories():
    """Initialize required directories for uploads and segments."""
    try:
        os.makedirs(UPLOAD_FOLDER, exist_ok=True)
        os.makedirs(SEGMENTS_FOLDER, exist_ok=True)
        logger.info("Directories initialized successfully")
    except Exception as e:
        logger.error(f"Error initializing directories: {e}")
        raise

init_directories()

# =============================================================================
# HELPER FUNCTIONS
# =============================================================================

def allowed_file(filename):
    """Check if file extension is allowed."""
    return Path(filename).suffix.lower() in ALLOWED_EXTENSIONS

def generate_video_id():
    """Generate unique video ID."""
    return str(uuid.uuid4())

def get_video_path(video_id):
    """Get path for original video file."""
    return os.path.join(UPLOAD_FOLDER, f"{video_id}.mp4")

def get_segment_dir(video_id, resolution):
    """Get directory path for segments of specific resolution."""
    return os.path.join(SEGMENTS_FOLDER, video_id, resolution)

def get_video_duration(file_path):
    
    cmd = [
        'ffprobe', '-v', 'error', 
        '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', 
        file_path
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=30)
        return float(result.stdout.strip())
    except subprocess.TimeoutExpired:
        logger.error(f"Timeout getting duration for {file_path}")
        return 0.0
    except subprocess.CalledProcessError as e:
        logger.error(f"Error getting duration: {e.stderr}")
        return 0.0
    except ValueError:
        logger.error(f"Invalid duration value for {file_path}")
        return 0.0

def get_segment_duration(segment_path):
    
    cmd = [
        'ffprobe', '-v', 'error',
        '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1',
        segment_path
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=10)
        return float(result.stdout.strip())
    except Exception as e:
        logger.warning(f"Error getting segment duration, using default: {e}")
        return HLS_TIME

# =============================================================================
# FFMPEG OPERATIONS
# =============================================================================

def run_ffmpeg_command(cmd, description="FFmpeg command", timeout=300):
    
    try:
        result = subprocess.run(
            cmd, 
            capture_output=True, 
            text=True, 
            check=True,
            timeout=timeout
        )
        logger.info(f"✓ {description} completed successfully")
        return True, result.stderr
    except subprocess.TimeoutExpired:
        logger.error(f"✗ {description} timed out after {timeout}s")
        return False, f"Command timed out after {timeout}s"
    except subprocess.CalledProcessError as e:
        logger.error(f"✗ {description} failed: {e.stderr}")
        return False, e.stderr
    except Exception as e:
        logger.error(f"✗ Unexpected error in {description}: {e}")
        return False, str(e)

def create_segments_manually(video_id, file_path, output_dir, resolution_name, resolution_config, hls_time):
    """
    Create video segments manually using FFmpeg.
    
    Args:
        hls_time: Segment duration in seconds
    """
    try:
        # Get video duration
        duration = get_video_duration(file_path)
        if duration == 0:
            logger.error(f"Invalid video duration for {file_path}")
            return False
            
        num_segments = int(duration / hls_time) + 1
        logger.info(f"Creating {num_segments} segments ({hls_time}s each) for {resolution_name}")
        
        # Calculate dynamic timeout based on resolution and segment length
        # Base timeout: 30s + (segment_duration * complexity_factor)
        complexity_factors = {
            '480p': 1.5,
            '720p': 2.0,
            '1080p': 3.0,
            '4k': 5.0
        }
        complexity = complexity_factors.get(resolution_name, 2.0)
        segment_timeout = int(30 + (hls_time * complexity))
        
        # Minimum 60s, maximum 600s (10 minutes)
        segment_timeout = max(60, min(segment_timeout, 600))
        
        logger.info(f"Using timeout of {segment_timeout}s per segment for {resolution_name}")
        
        # Create each segment
        failed_segments = []
        for i in range(num_segments):
            start_time = i * hls_time
            segment_path = os.path.join(output_dir, f'segment_{i:03d}.mp4')
            
            cmd = [
                'ffmpeg', '-ss', str(start_time), '-i', file_path,
                '-t', str(hls_time),
                '-vf', f"scale={resolution_config['scale']}:force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
                '-c:v', 'libx264', '-preset', 'fast',
                '-b:v', resolution_config['bitrate'],
                '-c:a', 'aac', '-b:a', '128k',
                '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
                '-f', 'mp4',
                '-y',
                segment_path
            ]
            
            success, output = run_ffmpeg_command(
                cmd, 
                f"Creating segment {i+1}/{num_segments} for {resolution_name}",
                timeout=segment_timeout  # Use dynamic timeout
            )
            
            if not success:
                logger.error(f"Failed to create segment {i}: {output}")
                failed_segments.append(i)   
                continue
        
        if failed_segments:
            logger.warning(f"Failed to create {len(failed_segments)} segments: {failed_segments}")
            # Return True if at least 80% of segments were created
            success_rate = (num_segments - len(failed_segments)) / num_segments
            return success_rate >= 0.8
        
        logger.info(f"✓ Successfully created {num_segments} segments for {resolution_name}")
        return True
        
    except Exception as e:
        logger.error(f"Unexpected error creating segments: {e}")
        return False

def create_json_playlist(video_id, segment_dir, resolution_name, source_file, resolution_config, hls_time):
    """
    Create JSON playlist with segment information.
    
    Args:
        hls_time: Segment duration in seconds
    """
    try:
        playlist_path = os.path.join(segment_dir, 'playlist.json')
        segment_files = sorted([f for f in os.listdir(segment_dir) if f.endswith('.mp4')])
        
        if not segment_files:
            logger.error(f"No segments found in {segment_dir}")
            return False
        
        segments = []
        for segment_file in segment_files:
            segment_path = os.path.join(segment_dir, segment_file)
            
            try:
                duration = get_segment_duration(segment_path)
                segment_size = os.path.getsize(segment_path)
                
                segments.append({
                    'filename': segment_file,
                    'duration': round(duration, 3),
                    'size': segment_size,
                    'url': f'/segment/{video_id}/{resolution_name}/{segment_file}'
                })
            except Exception as e:
                logger.warning(f"Error processing segment {segment_file}: {e}")
                continue
        
        total_duration = get_video_duration(source_file)
        
        playlist_data = {
            'video_id': video_id,
            'resolution': resolution_name,
            'segment_duration': hls_time,
            'total_duration': round(total_duration, 3),
            'segment_count': len(segments),
            'segments': segments,
            'bandwidth': resolution_config['bandwidth'],
            'bitrate': resolution_config['bitrate'],
            'scale': resolution_config['scale']
        }
        
        with open(playlist_path, 'w') as f:
            json.dump(playlist_data, f, indent=2)
            
        logger.info(f"✓ JSON playlist created for {resolution_name}: {playlist_path}")
        return True
        
    except Exception as e:
        logger.error(f"Failed to create JSON playlist: {e}")
        return False

def create_resolution_variant(video_id, file_path, resolution_config, hls_time):
    """
    Create all segments for a specific resolution.
    
    Args:
        hls_time: Segment duration in seconds
    """
    try:
        res_name = resolution_config['name']
        res_dir = get_segment_dir(video_id, res_name)
        os.makedirs(res_dir, exist_ok=True)
        
        success = create_segments_manually(video_id, file_path, res_dir, res_name, resolution_config, hls_time)
        
        if success:
            return create_json_playlist(video_id, res_dir, res_name, file_path, resolution_config, hls_time)
        
        return False
        
    except Exception as e:
        logger.error(f"Error creating resolution variant: {e}")
        return False

def create_master_playlist(video_id, hls_time):
    """
    Create master playlist JSON with all available resolutions.
    
    Args:
        hls_time: Segment duration in seconds
    """
    try:
        master_playlist_path = os.path.join(SEGMENTS_FOLDER, video_id, 'master.json')
        available_resolutions = []
        
        for res in RESOLUTIONS:
            res_playlist = os.path.join(SEGMENTS_FOLDER, video_id, res['name'], 'playlist.json')
            
            if os.path.exists(res_playlist):
                try:
                    with open(res_playlist, 'r') as f:
                        res_data = json.load(f)
                        available_resolutions.append({
                            'name': res['name'],
                            'bandwidth': res['bandwidth'],
                            'bitrate': res['bitrate'],
                            'scale': res['scale'],
                            'playlist': f"{res['name']}/playlist.json",
                            'segment_count': res_data['segment_count'],
                            'total_duration': res_data['total_duration']
                        })
                except Exception as e:
                    logger.warning(f"Error reading playlist for {res['name']}: {e}")
                    continue
        
        if not available_resolutions:
            logger.error("No resolution playlists available")
            return False
        
        master_data = {
            'video_id': video_id,
            'type': 'master_playlist',
            'version': '1.0',
            'segment_duration': hls_time,
            'resolutions': available_resolutions
        }
        
        with open(master_playlist_path, 'w') as f:
            json.dump(master_data, f, indent=2)
            
        logger.info(f"✓ Master JSON playlist created for {video_id}")
        return True
        
    except Exception as e:
        logger.error(f"Failed to create master playlist: {e}")
        return False

def process_video(video_id, file_path, hls_time=10):
    """
    Process video: create segments for all resolutions and master playlist.
    
    Args:
        video_id: Unique video identifier
        file_path: Path to source video
        hls_time: Segment duration in seconds (configurable)
    """
    logger.info(f"\n{'='*50}")
    logger.info(f"Starting video processing for: {video_id}")
    logger.info(f"HLS Segment Duration: {hls_time}s")
    logger.info(f"{'='*50}\n")
    
    try:
        # Verify source file exists
        if not os.path.exists(file_path):
            logger.error(f"Source file not found: {file_path}")
            return
        
        # Create segments for each resolution
        successful_resolutions = 0
        for resolution in RESOLUTIONS:
            if create_resolution_variant(video_id, file_path, resolution, hls_time):
                successful_resolutions += 1
        
        if successful_resolutions == 0:
            logger.error("Failed to create any resolution variants")
            return
        
        # Create master playlist
        create_master_playlist(video_id, hls_time)
        
        logger.info(f"\n{'='*50}")
        logger.info(f"Video processing completed for: {video_id}")
        logger.info(f"Successful resolutions: {successful_resolutions}/{len(RESOLUTIONS)}")
        logger.info(f"{'='*50}\n")
        
    except Exception as e:
        logger.error(f"Error processing video {video_id}: {e}")

# =============================================================================
# ROUTES
# =============================================================================

@app.route('/')
def index():
    """Render upload page."""
    return render_template('upload_videos/upload.html')


@app.route('/upload', methods=['POST'])
def upload_video():
    try:
        if 'videos' not in request.files:
            return jsonify({
                'status': 'error',
                'message': 'No video file provided'
            }), 400
        
        files = request.files.getlist('videos')
        
        if not files:
            return jsonify({
                'status': 'error',
                'message': 'No files selected'
            }), 400
        
        # Get configuration parameters
        hls_time = int(request.form.get('hls_time', HLS_TIME))
        buffer_size = int(request.form.get('buffer_size', 5))
        
        # Validate parameters
        if hls_time < 2 or hls_time > 60:
            return jsonify({
                'status': 'error',
                'message': 'Segment duration must be between 2 and 30 seconds'
            }), 400
        
        if buffer_size < 1 or buffer_size > 20:
            return jsonify({
                'status': 'error',
                'message': 'Buffer size must be between 1 and 20 segments'
            }), 400
        
        logger.info(f"Upload parameters - HLS Time: {hls_time}s, Buffer Size: {buffer_size} segments")
        
        video_data = []
        
        for file in files:
            try:
                if not file or not file.filename:
                    continue
                    
                if not allowed_file(file.filename):
                    return jsonify({
                        'status': 'error',
                        'message': f'Invalid file type: {file.filename}'
                    }), 400
                
                video_id = generate_video_id()
                file_path = get_video_path(video_id)
                file.save(file_path)
                
                video_title = request.form.get('title', file.filename)
                video_data.append({
                    'video_id': video_id,
                    'title': video_title,
                    'status': 'processing',
                    'hls_time': hls_time,
                    'buffer_size': buffer_size
                })
                
                # Start processing in background thread with custom hls_time
                thread = threading.Thread(target=process_video, args=(video_id, file_path, hls_time))
                thread.daemon = True
                thread.start()
                
            except Exception as e:
                logger.error(f"Error processing file {file.filename}: {e}")
                continue
        
        if not video_data:
            return jsonify({
                'status': 'error',
                'message': 'No valid files were uploaded'
            }), 400
        
        return jsonify({
            'status': 'success',
            'videos': video_data,
            'message': f'{len(video_data)} video(s) uploaded and processing started'
        })
        
    except Exception as e:
        logger.error(f"Error in upload endpoint: {e}")
        return jsonify({
            'status': 'error',
            'message': 'Internal server error'
        }), 500


@app.route('/stream/<video_id>')
def stream_video(video_id):  
    try:
        master_playlist = os.path.join(SEGMENTS_FOLDER, video_id, 'master.json')
        
        if not os.path.exists(master_playlist):
            return "Video not found or still processing", 404
        
        # Get buffer_size from query parameter (default to 5)
        buffer_size = request.args.get('buffer_size', 5, type=int)
            
        return render_template('video_player/player.html', 
                             video_id=video_id, 
                             video_title="Uploaded Video",
                             buffer_size=buffer_size)
        
    except Exception as e:
        logger.error(f"Error serving video {video_id}: {e}")
        return "Internal server error", 500

@app.route('/segment/<video_id>/<resolution>/<segment_name>')
def serve_segment(video_id, resolution, segment_name):
    try:
        segment_dir = get_segment_dir(video_id, resolution)
        segment_path = os.path.join(segment_dir, segment_name)
        
        if not os.path.exists(segment_path):
            logger.warning(f"Segment not found: {segment_path}")
            return jsonify({
                'status': 'error',
                'message': 'Segment not found'
            }), 404
        
        return send_from_directory(segment_dir, segment_name, mimetype='video/mp4')
        
    except Exception as e:
        logger.error(f"Error serving segment: {e}")
        return jsonify({
            'status': 'error',
            'message': 'Error serving segment'
        }), 500


@app.route('/playlist/<video_id>/master')
def get_master_playlist(video_id):
    try:
        master_playlist = os.path.join(SEGMENTS_FOLDER, video_id, 'master.json')
        
        if not os.path.exists(master_playlist):
            return jsonify({
                'status': 'error',
                'message': 'Playlist not found'
            }), 404
            
        with open(master_playlist, 'r') as f:
            playlist_data = json.load(f)
            
        return jsonify(playlist_data)
        
    except Exception as e:
        logger.error(f"Error getting master playlist: {e}")
        return jsonify({
            'status': 'error',
            'message': 'Error loading playlist'
        }), 500


@app.route('/playlist/<video_id>/<resolution>')
def get_resolution_playlist(video_id, resolution):
    try:
        playlist_path = os.path.join(SEGMENTS_FOLDER, video_id, resolution, 'playlist.json')
        
        if not os.path.exists(playlist_path):
            return jsonify({
                'status': 'error',
                'message': 'Playlist not found'
            }), 404
            
        with open(playlist_path, 'r') as f:
            playlist_data = json.load(f)
            
        return jsonify(playlist_data)
        
    except Exception as e:
        logger.error(f"Error getting resolution playlist: {e}")
        return jsonify({
            'status': 'error',
            'message': 'Error loading playlist'
        }), 500

@app.route('/video/<video_id>/status')
def video_status(video_id):
    try:
        master_playlist = os.path.join(SEGMENTS_FOLDER, video_id, 'master.json')
        
        if os.path.exists(master_playlist):
            return jsonify({'status': 'ready'})
        else:
            return jsonify({'status': 'processing'})
            
    except Exception as e:
        logger.error(f"Error checking video status: {e}")
        return jsonify({'status': 'error'}), 500


@app.route('/video/<video_id>/<resolution>/download')
def download_video(video_id, resolution):
    try:
        segment_dir = get_segment_dir(video_id, resolution)
        cache_file = os.path.join(segment_dir, 'cached_full.mp4')
        
        # Check if cached file exists
        if not os.path.exists(cache_file):
            segment_files = sorted(glob.glob(os.path.join(segment_dir, 'segment_*.mp4')))
            
            if not segment_files:
                return jsonify({
                    'status': 'error',
                    'message': 'No segments found'
                }), 404
            
            # Create concatenation list
            concat_list = os.path.join(segment_dir, 'concat_list.txt')
            
            try:
                with open(concat_list, 'w') as f:
                    for segment in segment_files:
                        abs_path = os.path.abspath(segment).replace('\\', '/')
                        f.write(f"file '{abs_path}'\n")
                
                # Concatenate segments
                cmd = [
                    'ffmpeg', '-f', 'concat', '-safe', '0',
                    '-i', os.path.abspath(concat_list),
                    '-c', 'copy', '-movflags', '+faststart',
                    '-y', os.path.abspath(cache_file)
                ]
                
                success, output = run_ffmpeg_command(cmd, "Concatenating segments", timeout=600)
                
                if not success:
                    return jsonify({
                        'status': 'error',
                        'message': f'Error creating video: {output}'
                    }), 500
                    
            finally:
                # Clean up concat list
                if os.path.exists(concat_list):
                    os.remove(concat_list)
        
        return send_from_directory(
            segment_dir,
            'cached_full.mp4',
            as_attachment=True,
            download_name=f'{video_id}_{resolution}.mp4'
        )
        
    except Exception as e:
        logger.error(f"Error downloading video: {e}")
        return jsonify({
            'status': 'error',
            'message': 'Error creating download'
        }), 500

# =============================================================================
# ERROR HANDLERS
# =============================================================================

@app.errorhandler(404)
def not_found(e):
    """Handle 404 errors."""
    return jsonify({'status': 'error', 'message': 'Resource not found'}), 404

@app.errorhandler(500)
def internal_error(e):
    """Handle 500 errors."""
    logger.error(f"Internal server error: {e}")
    return jsonify({'status': 'error', 'message': 'Internal server error'}), 500

# =============================================================================
# MAIN
# =============================================================================

if __name__ == '__main__':
    
    app.run(
        debug=True, 
        threaded=True, 
        host='0.0.0.0',  
        port=5000
    )