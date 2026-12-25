import { useEffect, useState, useRef, useCallback } from 'react';
import { ChevronUp, ChevronDown, Eye, EyeOff, Search, GripVertical, Lock, Unlock } from 'lucide-react';
import type { Canvas, FabricObject } from 'fabric';
import { useHistoryStore, isSystemOverlayObject } from '../../stores/historyStore';
import { useCanvasStore } from '../../stores/canvasStore';
import { getMinUserObjectIndex } from '../../hooks/useKeyboardShortcuts';

interface Props {
  canvas: Canvas | null;
  selectedObject: FabricObject | null;
  onSelect: (obj: FabricObject | null) => void;
  onBringToFront: () => void;
  onSendToBack: () => void;
}

// Stable per-object React keys that survive reordering and search filtering
const objectIds = new WeakMap<FabricObject, string>();
let nextObjectId = 1;

function getStableObjectKey(obj: FabricObject): string {
  let id = objectIds.get(obj);
  if (!id) {
    id = `layer-${nextObjectId++}`;
    objectIds.set(obj, id);
  }
  return id;
}

export function LayerPanel({
  canvas,
  selectedObject,
  onSelect,
  onBringToFront,
  onSendToBack,
}: Props) {
  const [objects, setObjects] = useState<FabricObject[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingObject, setEditingObject] = useState<FabricObject | null>(null);
  const [editingName, setEditingName] = useState('');
  const [draggedObject, setDraggedObject] = useState<FabricObject | null>(null);
  const [dragOverObject, setDragOverObject] = useState<FabricObject | null>(null);
  const editInputRef = useRef<HTMLInputElement>(null);

  const refreshObjects = useCallback(() => {
    if (!canvas) {
      setObjects([]);
      return;
    }
    const filteredObjs = canvas.getObjects().filter((obj) => !isSystemOverlayObject(obj));
    // Reverse so top-most layer is listed first
    setObjects([...filteredObjs].reverse());
  }, [canvas]);

  useEffect(() => {
    if (!canvas) {
      setObjects([]);
      return;
    }

    refreshObjects();

    const handleCanvasEvent = (e?: { target?: FabricObject }) => {
      if (e?.target && isSystemOverlayObject(e.target)) return;
      refreshObjects();
    };

    const handleWindowRefresh = (event: Event) => {
      const detail = (event as CustomEvent<{ canvas?: Canvas }>).detail;
      if (detail?.canvas === canvas) {
        refreshObjects();
      }
    };

    canvas.on('object:added', handleCanvasEvent);
    canvas.on('object:removed', handleCanvasEvent);
    canvas.on('object:modified', handleCanvasEvent);
    canvas.on('text:changed', refreshObjects);
    window.addEventListener('canvas:history-restored', handleWindowRefresh);
    window.addEventListener('canvas:loaded', handleWindowRefresh);

    return () => {
      canvas.off('object:added', handleCanvasEvent);
      canvas.off('object:removed', handleCanvasEvent);
      canvas.off('object:modified', handleCanvasEvent);
      canvas.off('text:changed', refreshObjects);
      window.removeEventListener('canvas:history-restored', handleWindowRefresh);
      window.removeEventListener('canvas:loaded', handleWindowRefresh);
    };
  }, [canvas, refreshObjects]);

  useEffect(() => {
    if (editingObject && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingObject]);

  const getObjectLabel = (obj: FabricObject): string => {
    const meta = obj as unknown as Record<string, unknown>;
    if (typeof meta.layerName === 'string' && meta.layerName.trim()) {
      return meta.layerName;
    }
    if (typeof meta.name === 'string' && meta.name.trim()) {
      return meta.name;
    }

    const index = objects.indexOf(obj);
    const layerNum = index >= 0 ? objects.length - index : 1;
    const type = obj.type || 'Object';

    if (type === 'i-text' || type === 'text' || type === 'textbox') {
      const text = (obj as unknown as { text?: string }).text || '';
      const firstLine = text.split('\n')[0] || 'Text';
      return firstLine.length > 22 ? `${firstLine.substring(0, 22)}...` : firstLine;
    }
    if (type === 'image') {
      return `Image ${layerNum}`;
    }
    if (typeof meta.fillPatternType === 'string' && meta.fillPatternType) {
      return `Pattern: ${meta.fillPatternType}`;
    }
    if (typeof meta.shapeFillType === 'string' && meta.shapeFillType) {
      return `${String(meta.shapeType || 'Shape')} (${meta.shapeFillType})`;
    }
    return `${type} ${layerNum}`;
  };

  const commitCanvasMutation = () => {
    if (!canvas) return;
    canvas.requestRenderAll();
    useCanvasStore.getState().setDirty(true);
    useHistoryStore.getState().saveState(canvas);
    refreshObjects();
  };

  const toggleVisibility = (obj: FabricObject, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canvas) return;
    obj.set('visible', obj.visible === false);
    commitCanvasMutation();
  };

  const toggleLock = (obj: FabricObject, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canvas) return;
    const isCurrentlyLocked = obj.selectable === false;
    const nextLocked = !isCurrentlyLocked;

    obj.set({
      selectable: !nextLocked,
      evented: !nextLocked,
    });

    if (nextLocked && canvas.getActiveObject() === obj) {
      canvas.discardActiveObject();
      onSelect(null);
    }

    commitCanvasMutation();
  };

  const handleDoubleClick = (obj: FabricObject) => {
    setEditingObject(obj);
    setEditingName(getObjectLabel(obj));
  };

  const handleRename = (obj: FabricObject) => {
    if (!canvas || editingName.trim() === '') {
      setEditingObject(null);
      return;
    }
    (obj as unknown as { layerName?: string }).layerName = editingName.trim();
    setEditingObject(null);
    commitCanvasMutation();
  };

  const handleKeyDown = (e: React.KeyboardEvent, obj: FabricObject) => {
    if (e.key === 'Enter') {
      handleRename(obj);
    } else if (e.key === 'Escape') {
      setEditingObject(null);
    }
  };

  const handleDrop = (e: React.DragEvent, targetObj: FabricObject) => {
    e.preventDefault();
    if (!canvas || !draggedObject || draggedObject === targetObj) {
      setDraggedObject(null);
      setDragOverObject(null);
      return;
    }

    const allObjs = canvas.getObjects();
    const minUserIdx = getMinUserObjectIndex(canvas);
    const rawTargetIdx = allObjs.indexOf(targetObj);

    if (rawTargetIdx !== -1) {
      const clampedIdx = Math.max(minUserIdx, rawTargetIdx);
      canvas.moveObjectTo(draggedObject, clampedIdx);
      commitCanvasMutation();
    }

    setDraggedObject(null);
    setDragOverObject(null);
  };

  const handleBringToFrontClick = () => {
    onBringToFront();
    refreshObjects();
  };

  const handleSendToBackClick = () => {
    onSendToBack();
    refreshObjects();
  };

  // Filter objects by search query
  const filteredObjects = objects.filter((obj) => {
    if (!searchQuery.trim()) return true;
    return getObjectLabel(obj).toLowerCase().includes(searchQuery.toLowerCase());
  });

  if (objects.length === 0) {
    return (
      <p style={{ color: 'var(--color-text-secondary)', fontSize: '0.875rem' }}>
        No objects on canvas. Write a letter or add text, shapes, or images to get started.
      </p>
    );
  }

  return (
    <div>
      {/* Search bar */}
      <div className="form-group" style={{ marginBottom: 12 }}>
        <div style={{ position: 'relative' }}>
          <Search
            size={14}
            style={{
              position: 'absolute',
              left: 10,
              top: '50%',
              transform: 'translateY(-50%)',
              color: 'var(--color-text-secondary)',
            }}
          />
          <input
            type="text"
            className="form-input"
            placeholder="Search layers..."
            aria-label="Search layers"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            style={{ paddingLeft: 32 }}
          />
        </div>
      </div>

      {/* Layer ordering controls */}
      <div className="flex gap-2" style={{ marginBottom: 12 }}>
        <button
          type="button"
          className="btn btn-secondary btn-icon"
          onClick={handleBringToFrontClick}
          disabled={!selectedObject}
          title="Bring to Front"
          aria-label="Bring to Front"
        >
          <ChevronUp size={16} />
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-icon"
          onClick={handleSendToBackClick}
          disabled={!selectedObject}
          title="Send to Back"
          aria-label="Send to Back"
        >
          <ChevronDown size={16} />
        </button>
      </div>

      {/* Layer list */}
      <div className="layer-list">
        {filteredObjects.map((obj) => {
          const isLocked = obj.selectable === false;
          const isVisible = obj.visible !== false;
          const isEditing = editingObject === obj;
          const label = getObjectLabel(obj);

          return (
            <div
              key={getStableObjectKey(obj)}
              className={`layer-item ${selectedObject === obj ? 'selected' : ''} ${
                dragOverObject === obj ? 'drag-over' : ''
              }`}
              draggable={!isEditing && !isLocked}
              onDragStart={() => setDraggedObject(obj)}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverObject(obj);
              }}
              onDrop={(e) => handleDrop(e, obj)}
              onDragEnd={() => {
                setDraggedObject(null);
                setDragOverObject(null);
              }}
              onClick={() => !isLocked && onSelect(obj)}
              onDoubleClick={() => !isLocked && handleDoubleClick(obj)}
              style={{
                opacity: draggedObject === obj ? 0.5 : isLocked ? 0.6 : 1,
                cursor: isEditing ? 'text' : isLocked ? 'not-allowed' : 'grab',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                <GripVertical
                  size={14}
                  style={{
                    color: 'var(--color-text-secondary)',
                    cursor: isLocked ? 'not-allowed' : 'grab',
                    flexShrink: 0,
                  }}
                />
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={(e) => toggleVisibility(obj, e)}
                  style={{ padding: 4 }}
                  title={isVisible ? 'Hide layer' : 'Show layer'}
                  aria-label={isVisible ? `Hide ${label}` : `Show ${label}`}
                >
                  {isVisible ? <Eye size={14} /> : <EyeOff size={14} />}
                </button>
                {isEditing ? (
                  <input
                    ref={editInputRef}
                    type="text"
                    className="form-input"
                    aria-label="Rename layer"
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={() => handleRename(obj)}
                    onKeyDown={(e) => handleKeyDown(e, obj)}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      padding: '4px 8px',
                      fontSize: '0.875rem',
                      minWidth: 0,
                    }}
                  />
                ) : (
                  <span className="layer-name" title="Double-click to rename">
                    {label}
                  </span>
                )}
                <button
                  type="button"
                  className="btn btn-icon"
                  onClick={(e) => toggleLock(obj, e)}
                  style={{ padding: 4, marginLeft: 'auto', flexShrink: 0 }}
                  title={isLocked ? 'Unlock layer' : 'Lock layer'}
                  aria-label={isLocked ? `Unlock ${label}` : `Lock ${label}`}
                >
                  {isLocked ? <Lock size={14} /> : <Unlock size={14} />}
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {searchQuery && filteredObjects.length === 0 && (
        <p
          style={{
            color: 'var(--color-text-secondary)',
            fontSize: '0.875rem',
            textAlign: 'center',
            marginTop: 16,
          }}
        >
          No layers match &quot;{searchQuery}&quot;
        </p>
      )}
    </div>
  );
}
