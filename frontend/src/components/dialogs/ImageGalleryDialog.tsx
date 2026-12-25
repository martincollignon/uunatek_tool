import { useState, useEffect, useCallback, useRef } from 'react';
import { X, Sparkles, Upload, ImageIcon, Trash2 } from 'lucide-react';
import { useImageGalleryStore } from '../../stores/imageGalleryStore';
import type { GalleryImage } from '../../types';

interface Props {
  open: boolean;
  onClose: () => void;
  onImageSelected: (dataUrl: string) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  gemini: 'AI Generated',
  upload: 'Uploaded',
  processed: 'Processed',
};

const SOURCE_ICONS: Record<string, React.ReactNode> = {
  gemini: <Sparkles size={12} />,
  upload: <Upload size={12} />,
  processed: <ImageIcon size={12} />,
};

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to read image data'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read image blob'));
    };
    reader.readAsDataURL(blob);
  });
}

export function ImageGalleryDialog({ open, onClose, onImageSelected }: Props) {
  const { images, initialize, removeImage, getImageBlob } = useImageGalleryStore();
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  const [isAddingToCanvas, setIsAddingToCanvas] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  // Load images on mount
  useEffect(() => {
    if (open) {
      initialize();
    }
  }, [open, initialize]);

  // Auto-focus dialog when opened for keyboard events
  useEffect(() => {
    if (open && dialogRef.current) {
      dialogRef.current.focus();
    }
  }, [open]);

  const handleImageClick = (image: GalleryImage) => {
    setSelectedImageId(image.id);
  };

  const handleDeleteImage = async (e: React.MouseEvent, imageId: string) => {
    e.stopPropagation();
    try {
      await removeImage(imageId);
      if (selectedImageId === imageId) {
        setSelectedImageId(null);
      }
    } catch (error) {
      console.error('Failed to delete image:', error);
    }
  };

  const handleAddToCanvas = useCallback(async () => {
    if (!selectedImageId || isAddingToCanvas) return;

    setIsAddingToCanvas(true);

    try {
      // Get the full image blob from the store
      const blob = await getImageBlob(selectedImageId);
      if (!blob) {
        console.error('Failed to get image blob');
        return;
      }

      // Convert blob to data URL (awaited so finally runs after read completes)
      const dataUrl = await blobToDataUrl(blob);
      onImageSelected(dataUrl);
      onClose();
    } catch (error) {
      console.error('Failed to add image to canvas:', error);
    } finally {
      setIsAddingToCanvas(false);
    }
  }, [selectedImageId, isAddingToCanvas, getImageBlob, onImageSelected, onClose]);

  // Handle keyboard shortcuts (Escape is handled by window listener below)
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && selectedImageId && !isAddingToCanvas) {
        handleAddToCanvas();
      }
    },
    [selectedImageId, isAddingToCanvas, handleAddToCanvas]
  );

  // Ensure Escape closes even if focus is outside the dialog element
  useEffect(() => {
    if (!open) return;
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleWindowKeyDown);
    return () => window.removeEventListener('keydown', handleWindowKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="linear-dialog-overlay" onClick={onClose}>
      <div
        ref={dialogRef}
        className="linear-dialog linear-dialog-lg"
        role="dialog"
        aria-modal="true"
        aria-labelledby="image-gallery-dialog-title"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        tabIndex={-1}
      >
        {/* Header */}
        <div className="linear-dialog-header">
          <div className="linear-dialog-header-content">
            <div className="linear-dialog-icon">
              <ImageIcon size={18} />
            </div>
            <div>
              <h2 id="image-gallery-dialog-title" className="linear-dialog-title">Image Gallery</h2>
              <p className="linear-dialog-subtitle">
                Select an image to add to your canvas
              </p>
            </div>
          </div>
          <button className="linear-close-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="linear-dialog-content">
          {images.length === 0 ? (
            <div className="gallery-empty">
              <div className="linear-empty-icon">
                <ImageIcon size={32} />
              </div>
              <p>No saved images.</p>
              <p className="gallery-empty-hint">
                Generate or process an image to save it here.
              </p>
            </div>
          ) : (
            <div className="gallery-grid">
              {images.map((image) => {
                const isSelected = selectedImageId === image.id;
                const label = `${SOURCE_LABELS[image.source] || 'Saved'} image`;
                return (
                  <div
                    key={image.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    aria-label={label}
                    className={`gallery-card ${isSelected ? 'gallery-card-selected' : ''}`}
                    onClick={() => handleImageClick(image)}
                    onKeyDown={(e) => {
                      if (e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleImageClick(image);
                      } else if (e.key === 'Enter' && !isSelected) {
                        e.preventDefault();
                        e.stopPropagation();
                        handleImageClick(image);
                      }
                    }}
                  >
                    <img
                      src={image.thumbnailDataUrl}
                      alt={label}
                      className="gallery-thumbnail"
                    />
                    <div className="gallery-badge">
                      {SOURCE_ICONS[image.source]}
                      <span>{SOURCE_LABELS[image.source]}</span>
                    </div>
                    <button
                      type="button"
                      className="gallery-delete-btn"
                      onClick={(e) => handleDeleteImage(e, image.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.stopPropagation();
                        }
                      }}
                      aria-label="Delete image"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="linear-dialog-footer">
          <div className="linear-footer-hint">
            <kbd>Enter</kbd> to add • <kbd>Esc</kbd> to cancel
          </div>
          <div className="linear-footer-actions">
            <button className="linear-btn linear-btn-ghost" onClick={onClose}>
              Cancel
            </button>
            <button
              className="linear-btn linear-btn-primary"
              onClick={handleAddToCanvas}
              disabled={!selectedImageId || isAddingToCanvas}
            >
              {isAddingToCanvas ? 'Adding...' : 'Add to Canvas'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
