import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  FileImage,
  Loader2,
  RefreshCw,
  RotateCcw,
  ScanLine,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  detectImageFormatFromBytes,
  validateImageFileMetadata,
} from '../../services/imageValidation';
import {
  OcrPipelineError,
  runMedicineLabelOcr,
} from '../../services/ocrService';
import type { OcrExecutionResult } from '../../services/ocrService';
import type { OcrStageStatus, SelectedImage } from '../../types/scan';

interface MedicineScannerScreenProps {
  image: SelectedImage | null;
  ocrStatus: OcrStageStatus;
  ocrStatusMessage: string;
  ocrProgress: number;
  ocrFailedStage: string | null;
  preprocessingWarning: string | null;
  onImageSelected: (image: SelectedImage) => void;
  onRemoveImage: () => void;
  onStatusChange: (
    status: OcrStageStatus,
    message: string,
    progress?: number,
    failedStage?: string | null
  ) => void;
  onOcrCompleted: (result: OcrExecutionResult) => void;
  onGoToResults: () => void;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isCameraContextAllowed(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext) return true;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function MedicineScannerScreen({
  image,
  ocrStatus,
  ocrStatusMessage,
  ocrProgress,
  ocrFailedStage,
  preprocessingWarning,
  onImageSelected,
  onRemoveImage,
  onStatusChange,
  onOcrCompleted,
  onGoToResults,
}: MedicineScannerScreenProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const isMountedRef = useRef(true);
  const isProcessingRef = useRef(false);

  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [pendingCapture, setPendingCapture] = useState<SelectedImage | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [applyThreshold, setApplyThreshold] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const stopCameraStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraOpen(false);
  };

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isCameraOpen && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      void videoRef.current.play().catch(() => {
        stopCameraStream();
        const msg =
          'Unable to start camera preview playback. Check camera permissions and retry.';
        setErrorMessage(msg);
        onStatusChange('error', msg, 0);
      });
    }
  }, [isCameraOpen]);

  const readImageDimensions = (
    dataUrl: string
  ): Promise<{ width: number | null; height: number | null }> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        resolve({ width: null, height: null });
      };
      img.src = dataUrl;
    });
  };

  const handleFileValidationAndLoad = async (file: File) => {
    if (isProcessingRef.current) return;
    setErrorMessage(null);
    setPendingCapture(null);

    const metaCheck = validateImageFileMetadata(file);
    if (!metaCheck.valid) {
      const msg = metaCheck.error || 'Invalid image file.';
      setErrorMessage(msg);
      onStatusChange('error', msg, 0);
      return;
    }

    // Verify magic bytes independently of extension or browser MIME guess
    try {
      const headerBuffer = await file.slice(0, 16).arrayBuffer();
      const detectedFormat = detectImageFormatFromBytes(
        new Uint8Array(headerBuffer)
      );
      if (!detectedFormat) {
        const msg =
          'Invalid or corrupted image header. Please upload an authentic JPG, PNG, WebP, or BMP image.';
        setErrorMessage(msg);
        onStatusChange('error', msg, 0);
        return;
      }
    } catch {
      const msg = 'Unable to inspect the selected image file bytes.';
      setErrorMessage(msg);
      onStatusChange('error', msg, 0);
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const result = typeof reader.result === 'string' ? reader.result : null;
      if (!result) {
        const msg = 'Failed to read the selected image file.';
        setErrorMessage(msg);
        onStatusChange('error', msg, 0);
        return;
      }

      stopCameraStream();
      const dimensions = await readImageDimensions(result);
      if (
        dimensions.width === null ||
        dimensions.height === null ||
        dimensions.width <= 0 ||
        dimensions.height <= 0
      ) {
        const msg =
          'The selected file is corrupted and could not be decoded as a valid image.';
        setErrorMessage(msg);
        onStatusChange('error', msg, 0);
        return;
      }

      onImageSelected({
        dataUrl: result,
        fileName: file.name,
        mimeType: file.type || 'image/unknown',
        sizeBytes: file.size,
        width: dimensions.width,
        height: dimensions.height,
        source: 'upload',
        capturedAt: new Date().toISOString(),
      });
    };

    reader.onerror = () => {
      const msg = 'An error occurred while reading the image file.';
      setErrorMessage(msg);
      onStatusChange('error', msg, 0);
    };

    reader.readAsDataURL(file);
  };

  const handleFileInputChange = (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    if (file) {
      void handleFileValidationAndLoad(file);
    }
    event.target.value = '';
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) {
      void handleFileValidationAndLoad(file);
    }
  };

  const handleOpenCamera = async () => {
    if (isProcessingRef.current) return;
    setErrorMessage(null);
    setPendingCapture(null);

    if (!isCameraContextAllowed()) {
      const msg =
        'Live camera access requires a secure HTTPS connection or localhost.';
      setErrorMessage(msg);
      onStatusChange('error', msg, 0);
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const msg =
        'Live camera access is not supported by this browser. Upload an image file instead.';
      setErrorMessage(msg);
      onStatusChange('error', msg, 0);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      if (!stream || stream.getVideoTracks().length === 0) {
        stream?.getTracks().forEach((track) => track.stop());
        const msg =
          'Camera returned no active video stream. Please check camera hardware or upload an image.';
        setErrorMessage(msg);
        onStatusChange('error', msg, 0);
        return;
      }

      // If component unmounted while awaiting permission, immediately release camera tracks
      if (!isMountedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      setIsCameraOpen(true);
      onStatusChange(
        'camera_active',
        'Camera stream active. Align the medicine label and select Capture Image.',
        0
      );
    } catch (err) {
      let msg = 'Unable to access camera.';
      if (err instanceof DOMException) {
        if (
          err.name === 'NotAllowedError' ||
          err.name === 'PermissionDeniedError'
        ) {
          msg =
            'Camera permission was denied. Allow camera access in browser settings or upload an image file instead.';
        } else if (
          err.name === 'NotFoundError' ||
          err.name === 'DevicesNotFoundError'
        ) {
          msg =
            'No camera device was detected on this system. Please upload a medicine packaging image.';
        } else if (err.name === 'NotReadableError') {
          msg =
            'The camera is currently in use by another application. Close other camera apps and retry.';
        } else if (err.name === 'SecurityError') {
          msg =
            'Camera access was blocked due to browser security policy (HTTPS required).';
        }
      }
      setErrorMessage(msg);
      onStatusChange('error', msg, 0);
    }
  };

  const handleCaptureImage = () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) {
      setErrorMessage(
        'Camera feed is still initializing. Please wait a moment and try capturing again.'
      );
      return;
    }

    const width = video.videoWidth;
    const height = video.videoHeight;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setErrorMessage('Unable to initialize canvas buffer for camera capture.');
      return;
    }

    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/png');
    const approxBytes = Math.round((dataUrl.length * 3) / 4);

    // Release hardware tracks immediately while user reviews captured frame
    stopCameraStream();
    setErrorMessage(null);

    const captured: SelectedImage = {
      dataUrl,
      fileName: `camera-capture-${Date.now()}.png`,
      mimeType: 'image/png',
      sizeBytes: approxBytes,
      width,
      height,
      source: 'camera',
      capturedAt: new Date().toISOString(),
    };

    setPendingCapture(captured);
    onStatusChange(
      'camera_review',
      'Photo captured. Select Accept Image to use it or Retake to capture again.',
      0
    );
  };

  const handleAcceptCapture = () => {
    if (!pendingCapture) return;
    const accepted = pendingCapture;
    setPendingCapture(null);
    setErrorMessage(null);
    onImageSelected(accepted);
  };

  const handleRetakeCapture = () => {
    setPendingCapture(null);
    void handleOpenCamera();
  };

  const handleDiscardCapture = () => {
    setPendingCapture(null);
    setErrorMessage(null);
    onStatusChange(
      image ? 'image_ready' : 'idle',
      image
        ? 'Image loaded and validated. Press Process Image to extract packaging text.'
        : 'Upload a medicine packaging image or open the camera to begin.',
      0
    );
  };

  const handleRemoveImage = () => {
    if (isProcessingRef.current) return;
    setErrorMessage(null);
    setPendingCapture(null);
    stopCameraStream();
    onRemoveImage();
  };

  const handleProcessImage = async () => {
    if (isProcessingRef.current) return;
    setErrorMessage(null);

    if (!image) {
      const msg =
        'Upload or capture a medicine packaging image before running OCR processing.';
      setErrorMessage(msg);
      onStatusChange('error', msg, 0, 'Validating image');
      return;
    }

    isProcessingRef.current = true;
    setIsProcessing(true);
    onStatusChange('validating', 'Validating image...', 10, null);

    try {
      const result = await runMedicineLabelOcr(image.dataUrl, {
        preprocessing: { applyThreshold },
        onProgress: (update) => {
          if (!isMountedRef.current) return;
          onStatusChange(update.stage, update.message, update.progress, null);
        },
      });

      if (!isMountedRef.current) return;
      onOcrCompleted(result);
    } catch (error) {
      if (!isMountedRef.current) return;
      const msg =
        error instanceof Error
          ? error.message
          : 'OCR processing failed unexpectedly.';
      const failedStage =
        error instanceof OcrPipelineError
          ? error.stageLabel
          : 'OCR Processing';
      const failedProgress =
        error instanceof OcrPipelineError ? error.progressAtFailure : 0;

      setErrorMessage(msg);
      onStatusChange('error', msg, failedProgress, failedStage);
    } finally {
      isProcessingRef.current = false;
      if (isMountedRef.current) {
        setIsProcessing(false);
      }
    }
  };

  const statusPresentation = (() => {
    switch (ocrStatus) {
      case 'camera_active':
        return {
          label: 'Camera Active',
          tone: 'text-blue-800 bg-blue-50 border-blue-200',
          icon: <Camera className="w-4 h-4 text-blue-700 shrink-0" />,
        };
      case 'camera_review':
        return {
          label: 'Review Capture',
          tone: 'text-blue-800 bg-blue-50 border-blue-200',
          icon: <Camera className="w-4 h-4 text-blue-700 shrink-0" />,
        };
      case 'image_ready':
        return {
          label: 'Image Ready',
          tone: 'text-emerald-800 bg-emerald-50 border-emerald-200',
          icon: <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />,
        };
      case 'validating':
        return {
          label: 'Validating Image',
          tone: 'text-blue-900 bg-blue-50 border-blue-200',
          icon: (
            <Loader2 className="w-4 h-4 text-blue-700 shrink-0 animate-spin" />
          ),
        };
      case 'initializing_preprocessing':
        return {
          label: 'Initializing Image Processing',
          tone: 'text-blue-900 bg-blue-50 border-blue-200',
          icon: (
            <Loader2 className="w-4 h-4 text-blue-700 shrink-0 animate-spin" />
          ),
        };
      case 'preprocessing':
        return {
          label: 'Preprocessing Image',
          tone: 'text-blue-900 bg-blue-50 border-blue-200',
          icon: (
            <Loader2 className="w-4 h-4 text-blue-700 shrink-0 animate-spin" />
          ),
        };
      case 'initializing_ocr':
        return {
          label: 'Initializing OCR',
          tone: 'text-blue-900 bg-blue-50 border-blue-200',
          icon: (
            <Loader2 className="w-4 h-4 text-blue-700 shrink-0 animate-spin" />
          ),
        };
      case 'recognizing':
        return {
          label: 'Recognizing Text',
          tone: 'text-blue-900 bg-blue-50 border-blue-200',
          icon: (
            <Loader2 className="w-4 h-4 text-blue-700 shrink-0 animate-spin" />
          ),
        };
      case 'extracting':
        return {
          label: 'Extracting Fields',
          tone: 'text-blue-900 bg-blue-50 border-blue-200',
          icon: (
            <Loader2 className="w-4 h-4 text-blue-700 shrink-0 animate-spin" />
          ),
        };
      case 'preparing':
        return {
          label: 'Preparing Results',
          tone: 'text-blue-900 bg-blue-50 border-blue-200',
          icon: (
            <Loader2 className="w-4 h-4 text-blue-700 shrink-0 animate-spin" />
          ),
        };
      case 'completed':
        return {
          label: 'Processing Completed',
          tone: 'text-emerald-800 bg-emerald-50 border-emerald-200',
          icon: <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />,
        };
      case 'error':
        return {
          label: ocrFailedStage
            ? `Failed: ${ocrFailedStage}`
            : 'Processing Failed',
          tone: 'text-red-800 bg-red-50 border-red-200',
          icon: <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />,
        };
      case 'idle':
      default:
        return {
          label: 'Awaiting Image',
          tone: 'text-slate-700 bg-slate-50 border-slate-200',
          icon: <ScanLine className="w-4 h-4 text-slate-600 shrink-0" />,
        };
    }
  })();

  const isActiveOcr =
    ocrStatus === 'validating' ||
    ocrStatus === 'initializing_preprocessing' ||
    ocrStatus === 'preprocessing' ||
    ocrStatus === 'initializing_ocr' ||
    ocrStatus === 'recognizing' ||
    ocrStatus === 'extracting' ||
    ocrStatus === 'preparing';

  return (
    <section aria-labelledby="scanner-heading" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1
            id="scanner-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance"
          >
            Medicine Scanner
          </h1>
          <p className="mt-1 text-sm sm:text-base text-slate-600 max-w-2xl">
            Upload a clear photo of medicine packaging or capture one with your
            camera to extract printed label text.
          </p>
        </div>
      </div>

      {/* Hidden reusable file input for initial upload & replacing existing image */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,.bmp,image/jpeg,image/png,image/webp,image/bmp"
        onChange={handleFileInputChange}
        className="sr-only"
        aria-label="Upload medicine label image"
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Image Acquisition & Preview */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl shadow-xs p-6 flex flex-col justify-between gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-slate-900">
              Packaging Image Input
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {!isCameraOpen && !pendingCapture && (
                <button
                  type="button"
                  onClick={() => void handleOpenCamera()}
                  disabled={isProcessing}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-slate-600" />
                  Open Camera
                </button>
              )}

              {isCameraOpen && (
                <>
                  <button
                    type="button"
                    onClick={handleCaptureImage}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    Capture Image
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      stopCameraStream();
                      onStatusChange(
                        image ? 'image_ready' : 'idle',
                        image
                          ? 'Image loaded and validated.'
                          : 'Upload a medicine packaging image or open the camera to begin.',
                        0
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                    Close Camera
                  </button>
                </>
              )}

              {pendingCapture && !isCameraOpen && (
                <>
                  <button
                    type="button"
                    onClick={handleAcceptCapture}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    Accept Image
                  </button>
                  <button
                    type="button"
                    onClick={handleRetakeCapture}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Retake
                  </button>
                  <button
                    type="button"
                    onClick={handleDiscardCapture}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-600 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                    Cancel
                  </button>
                </>
              )}

              {image && !isCameraOpen && !pendingCapture && (
                <>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isProcessing}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4 text-slate-600" />
                    Replace Image
                  </button>
                  <button
                    type="button"
                    onClick={handleRemoveImage}
                    disabled={isProcessing}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    Remove Image
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Interactive viewport: Camera, Capture Review, Preview, or Upload Dropzone */}
          {isCameraOpen ? (
            <div className="space-y-3">
              <div className="relative overflow-hidden rounded-lg border border-slate-300 bg-slate-950 aspect-video flex items-center justify-center">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
              </div>
              <p className="text-xs text-slate-600">
                Hold the medicine label steady inside the frame with even
                lighting, then select Capture Image.
              </p>
            </div>
          ) : pendingCapture ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-blue-200 bg-slate-50 p-3 flex items-center justify-center min-h-[280px] max-h-[380px] overflow-hidden">
                <img
                  src={pendingCapture.dataUrl}
                  alt="Captured medicine packaging preview awaiting confirmation"
                  className="max-h-[350px] w-auto object-contain rounded"
                />
              </div>
              <p className="text-xs text-slate-600 tabular-nums">
                Captured photo ({pendingCapture.width} × {pendingCapture.height}{' '}
                px). Confirm with Accept Image or press Retake.
              </p>
            </div>
          ) : image ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex items-center justify-center min-h-[280px] max-h-[380px] overflow-hidden">
                <img
                  src={image.dataUrl}
                  alt={`Preview of ${image.fileName}`}
                  className="max-h-[350px] w-auto object-contain rounded"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 tabular-nums">
                <span className="font-medium text-slate-800 truncate max-w-[240px]">
                  {image.fileName}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {image.source === 'camera' ? 'Live Camera' : 'Uploaded File'}
                </span>
                <span aria-hidden="true">·</span>
                <span>{formatFileSize(image.sizeBytes)}</span>
                {image.width && image.height && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {image.width} × {image.height} px
                    </span>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-lg border-2 border-dashed p-8 sm:p-10 text-center flex flex-col items-center justify-center min-h-[300px] transition-colors ${
                isDragging
                  ? 'border-blue-600 bg-blue-50/70'
                  : 'border-slate-300 bg-slate-50/60 hover:border-slate-400'
              }`}
            >
              <div className="w-12 h-12 rounded-lg bg-blue-50 border border-blue-100 flex items-center justify-center mb-4">
                <Upload className="w-5 h-5 text-blue-700" />
              </div>
              <p className="text-sm font-medium text-slate-900">
                Drop a medicine packaging image here
              </p>
              <p className="mt-1 text-xs text-slate-600 max-w-sm">
                Supports JPG, PNG, WebP, and BMP files up to 15 MB. Ensure text
                is sharp and legible.
              </p>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileImage className="w-4 h-4" />
                Select Image File
              </button>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              <AlertCircle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        {/* Right: OCR Pipeline & Processing Status */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl shadow-xs p-6 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                OCR Processing Status
              </h2>
              <p className="mt-1 text-xs text-slate-600">
                Live progress for image preprocessing and Tesseract.js text
                extraction.
              </p>
            </div>

            <div
              role="status"
              aria-live="polite"
              className={`rounded-lg border px-4 py-3.5 space-y-2 ${statusPresentation.tone}`}
            >
              <div className="flex items-center justify-between gap-2 text-sm font-semibold">
                <span className="inline-flex items-center gap-2">
                  {statusPresentation.icon}
                  <span>{statusPresentation.label}</span>
                </span>
                {(ocrStatus === 'image_ready' ||
                  isActiveOcr ||
                  ocrStatus === 'completed' ||
                  (ocrStatus === 'error' && ocrProgress > 0)) && (
                  <span className="font-mono text-xs tabular-nums">
                    {ocrProgress}%
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed opacity-90">
                {ocrStatusMessage}
              </p>
              {(ocrStatus === 'image_ready' ||
                isActiveOcr ||
                ocrStatus === 'completed' ||
                (ocrStatus === 'error' && ocrProgress > 0)) && (
                <div
                  className={`w-full h-1.5 rounded-full overflow-hidden ${
                    ocrStatus === 'error'
                      ? 'bg-red-100'
                      : ocrStatus === 'completed'
                        ? 'bg-emerald-100'
                        : 'bg-blue-100'
                  }`}
                >
                  <div
                    className={`h-full transition-all duration-150 ${
                      ocrStatus === 'error'
                        ? 'bg-red-600'
                        : ocrStatus === 'completed'
                          ? 'bg-emerald-600'
                          : 'bg-blue-700'
                    }`}
                    style={{ width: `${ocrProgress}%` }}
                  />
                </div>
              )}
              {ocrStatus === 'error' && image && !isProcessing && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => void handleProcessImage()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-800 bg-white border border-red-300 hover:bg-red-100/60 rounded-md transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Retry Processing
                  </button>
                </div>
              )}
            </div>

            {preprocessingWarning && (
              <div
                role="status"
                className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
              >
                <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                <span>{preprocessingWarning}</span>
              </div>
            )}

            <div className="border-t border-slate-200 pt-4 space-y-3">
              <h3 className="text-xs font-semibold text-slate-700">
                Extraction Pipeline Stages
              </h3>

              <div className="divide-y divide-slate-100 text-xs">
                <div className="py-2.5 flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium text-slate-900">
                      01. Image Preprocessing
                    </p>
                    <p className="text-slate-600 mt-0.5">
                      Orientation, resizing, grayscale, contrast &amp; noise
                      reduction
                    </p>
                  </div>
                  <span className="font-mono text-slate-500 whitespace-nowrap shrink-0">
                    OpenCV.js
                  </span>
                </div>

                <div className="py-2.5 flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium text-slate-900">
                      02. Optical Character Recognition
                    </p>
                    <p className="text-slate-600 mt-0.5">
                      English printed medicine packaging text extraction
                    </p>
                  </div>
                  <span className="font-mono text-slate-500 whitespace-nowrap shrink-0">
                    Tesseract.js
                  </span>
                </div>

                <div className="py-2.5 flex items-start justify-between gap-3">
                  <div>
                    <p className="font-medium text-slate-900">
                      03. Rule-Based Field Parsing
                    </p>
                    <p className="text-slate-600 mt-0.5">
                      Medicine name, strength, MFG/EXP dates, and batch
                    </p>
                  </div>
                  <span className="font-mono text-slate-500 whitespace-nowrap shrink-0">
                    Parser
                  </span>
                </div>
              </div>

              <label className="flex items-start gap-2.5 pt-2 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={applyThreshold}
                  onChange={(e) => setApplyThreshold(e.target.checked)}
                  disabled={isProcessing}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span>
                  Enable high-contrast binary thresholding (helpful for
                  low-contrast or faint blister packs)
                </span>
              </label>
            </div>
          </div>

          <div className="space-y-2.5 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={() => void handleProcessImage()}
              disabled={!image || isCameraOpen || Boolean(pendingCapture) || isProcessing}
              className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-200 disabled:text-slate-500 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer inline-flex items-center justify-center gap-2"
            >
              {isProcessing && <Loader2 className="w-4 h-4 animate-spin" />}
              {isProcessing ? 'Processing Image...' : 'Process Image'}
            </button>

            <button
              type="button"
              onClick={onGoToResults}
              disabled={isProcessing}
              className="w-full py-2 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
            >
              Open Scan Results Review
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
