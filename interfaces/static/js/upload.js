const uploadArea = document.getElementById('uploadArea');
const fileInput = document.getElementById('fileInput');
const fileInfo = document.getElementById('fileInfo');
const fileName = document.getElementById('fileName');
const fileSize = document.getElementById('fileSize');
const uploadBtn = document.getElementById('uploadBtn');
const cancelBtn = document.getElementById('cancelBtn');
const uploadForm = document.getElementById('uploadForm');
const successMessage = document.getElementById('successMessage');

// Configuration sliders
const hlsTimeSlider = document.getElementById('hlsTime');
const hlsTimeValue = document.getElementById('hlsTimeValue');
const bufferSizeSlider = document.getElementById('bufferSize');
const bufferSizeValue = document.getElementById('bufferSizeValue');

let selectedFile = null;

// Update slider value displays
hlsTimeSlider.addEventListener('input', (e) => {
    hlsTimeValue.textContent = e.target.value;
});

bufferSizeSlider.addEventListener('input', (e) => {
    bufferSizeValue.textContent = e.target.value;
});

uploadArea.addEventListener('click', () => fileInput.click());

uploadArea.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadArea.classList.add('drag-over');
});

uploadArea.addEventListener('dragleave', () => {
    uploadArea.classList.remove('drag-over');
});

uploadArea.addEventListener('drop', (e) => {
    e.preventDefault();
    uploadArea.classList.remove('drag-over');
    const files = e.dataTransfer.files;
    if (files.length > 0 && files[0].type.startsWith('video/')) {
        handleFile(files[0]);
    }
});

fileInput.addEventListener('change', (e) => {
    if (e.target.files.length > 0) {
        handleFile(e.target.files[0]);
    }
});

function handleFile(file) {
    selectedFile = file;
    fileName.textContent = file.name;
    fileSize.textContent = (file.size / (1024 * 1024)).toFixed(2) + ' MB';
    fileInfo.classList.add('active');
    uploadBtn.disabled = false;
}

cancelBtn.addEventListener('click', () => {
    selectedFile = null;
    fileInput.value = '';
    fileInfo.classList.remove('active');
    uploadBtn.disabled = true;
    uploadForm.reset();
    successMessage.classList.remove('active');

    // Reset sliders to default
    hlsTimeSlider.value = 10;
    hlsTimeValue.textContent = '10';
    bufferSizeSlider.value = 5;
    bufferSizeValue.textContent = '5';
});

uploadForm.addEventListener('submit', (e) => {
    e.preventDefault();

    console.log('Form submitted');

    if (!selectedFile) {
        console.log('No file selected');
        return;
    }

    const formData = new FormData();
    formData.append('videos', selectedFile);

    // Add configuration parameters
    formData.append('hls_time', hlsTimeSlider.value);
    formData.append('buffer_size', bufferSizeSlider.value);

    console.log('Upload config:', {
        hls_time: hlsTimeSlider.value,
        buffer_size: bufferSizeSlider.value
    });

    uploadBtn.disabled = true;
    cancelBtn.disabled = true;
    uploadBtn.textContent = 'Uploading...';

    const xhr = new XMLHttpRequest();

    xhr.addEventListener('load', () => {
        console.log('Upload complete, status:', xhr.status);
        console.log('Response text:', xhr.responseText);

        if (xhr.status === 200) {
            try {
                const result = JSON.parse(xhr.responseText);
                console.log('Parsed response:', result);

                if (result.status === 'success') {
                    const videoId = result.videos[0].video_id;
                    const bufferSize = result.videos[0].buffer_size;

                    // Show processing message
                    successMessage.textContent = `✓ Video uploaded! Processing with ${result.videos[0].hls_time}s segments...`;
                    successMessage.classList.add('active');

                    // Poll for video status
                    let attempts = 0;
                    const maxAttempts = 60;

                    const checkInterval = setInterval(() => {
                        attempts++;

                        fetch(`/video/${videoId}/status`)
                            .then(response => response.json())
                            .then(data => {
                                console.log('Status check attempt', attempts, ':', data.status);

                                if (data.status === 'ready') {
                                    clearInterval(checkInterval);
                                    successMessage.textContent = '✓ Video ready! Redirecting...';
                                    setTimeout(() => {
                                        // Pass buffer_size to player
                                        window.location.href = `/stream/${videoId}?buffer_size=${bufferSize}`;
                                    }, 1000);
                                } else {
                                    successMessage.textContent = `✓ Processing... (${attempts * 2}s)`;
                                }

                                // Give up after max attempts
                                if (attempts >= maxAttempts) {
                                    clearInterval(checkInterval);
                                    successMessage.textContent = '✓ Taking longer than expected. Click here to check.';
                                    successMessage.style.cursor = 'pointer';
                                    successMessage.onclick = () => {
                                        window.location.href = `/stream/${videoId}?buffer_size=${bufferSize}`;
                                    };
                                }
                            })
                            .catch(error => {
                                console.error('Status check error:', error);
                            });
                    }, 2000);

                } else {
                    alert('Upload failed: ' + (result.message || 'Unknown error'));
                    resetUploadForm();
                }
            } catch (error) {
                console.error('JSON parse error:', error);
                console.error('Response was:', xhr.responseText);
                alert('Error processing server response: ' + error.message);
                resetUploadForm();
            }
        } else {
            alert('Upload failed with status: ' + xhr.status);
            resetUploadForm();
        }
    });

    xhr.addEventListener('error', () => {
        console.error('Upload error');
        alert('Upload error. Please try again.');
        resetUploadForm();
    });

    console.log('Sending request to /upload');
    xhr.open('POST', '/upload');
    xhr.send(formData);
});

function resetUploadForm() {
    uploadBtn.disabled = false;
    cancelBtn.disabled = false;
    uploadBtn.textContent = 'Upload Video';
    successMessage.classList.remove('active');
}