import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Trash2, Edit3, Feather, Mail } from 'lucide-react';
import { useProjectStore } from '../stores/projectStore';
import { NewProjectDialog } from '../components/dialogs/NewProjectDialog';
import { ENVELOPE_DIMENSIONS, PAPER_DIMENSIONS, type Project } from '../types';

function formatPaperBadge(project: Project): string {
  const preset = PAPER_DIMENSIONS[project.paper_size];
  if (project.paper_size === 'us_letter') {
    return `US Letter (${project.width_mm} × ${project.height_mm} mm)`;
  }
  if (project.paper_size === 'business_card') {
    return `Business Card (${project.width_mm} × ${project.height_mm} mm)`;
  }
  if (project.paper_size === 'custom') {
    return `Custom (${project.width_mm} × ${project.height_mm} mm)`;
  }
  if (preset) {
    return `${project.paper_size.toUpperCase()} (${project.width_mm} × ${project.height_mm} mm)`;
  }
  return `${project.width_mm} × ${project.height_mm} mm`;
}

function formatEnvelopeBadge(project: Project): string | null {
  if (!project.include_envelope) return null;
  const sizeKey = project.envelope_size;
  if (sizeKey && sizeKey !== 'none') {
    const preset = ENVELOPE_DIMENSIONS[sizeKey];
    if (preset) {
      const w = project.envelope_width_mm ?? preset.width;
      const h = project.envelope_height_mm ?? preset.height;
      return `${preset.name} Envelope (${w} × ${h} mm)`;
    }
  }
  return 'Envelope';
}

export function HomePage() {
  const navigate = useNavigate();
  const { projects, isLoading, loadProjects, deleteProject } = useProjectStore();
  const [showNewDialog, setShowNewDialog] = useState(false);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const handleProjectCreated = (project: Project) => {
    setShowNewDialog(false);
    navigate(`/editor/${project.id}`);
  };

  const handleDeleteProject = async (e: React.MouseEvent, projectId: string) => {
    e.stopPropagation();
    if (confirm('Are you sure you want to delete this project?')) {
      await deleteProject(projectId);
    }
  };

  return (
    <div className="page">
      <div
        className="flex justify-between items-center"
        style={{ marginBottom: 24, gap: 16, flexWrap: 'wrap' }}
      >
        <div>
          <h2 style={{ marginBottom: 4 }}>Letters &amp; Projects</h2>
          <p style={{ fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
            Compose handwritten pen-plotter letters, greeting cards, and matching envelopes.
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setShowNewDialog(true)}>
          <Plus size={18} />
          New Letter / Project
        </button>
      </div>

      {isLoading ? (
        <p style={{ color: 'var(--color-text-secondary)' }}>Loading projects...</p>
      ) : projects.length === 0 ? (
        <div
          className="card"
          style={{
            textAlign: 'center',
            padding: '56px 32px',
            maxWidth: 540,
            margin: '32px auto',
          }}
        >
          <div
            style={{
              width: 52,
              height: 52,
              borderRadius: '14px',
              background: 'var(--color-primary-subtle)',
              color: 'var(--color-primary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: 16,
            }}
          >
            <Feather size={26} />
          </div>
          <h3 style={{ fontSize: '1.125rem', fontWeight: 600, marginBottom: 8 }}>
            Start your first handwritten letter
          </h3>
          <p
            style={{
              color: 'var(--color-text-secondary)',
              marginBottom: 24,
              fontSize: '0.9rem',
              lineHeight: 1.5,
            }}
          >
            Pick a paper size (A4, A5, US Letter, or card), optionally pair a matching envelope,
            and write with built-in single-line plotter handwriting fonts.
          </p>
          <button className="btn btn-primary" onClick={() => setShowNewDialog(true)}>
            <Plus size={18} />
            Create New Letter / Project
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-3" style={{ gap: 16 }}>
          {projects.map((project) => {
            const envelopeBadge = formatEnvelopeBadge(project);
            return (
              <div
                key={project.id}
                className="card"
                style={{ cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 10 }}
                onClick={() => navigate(`/editor/${project.id}`)}
              >
                <div className="flex justify-between items-center" style={{ gap: 8 }}>
                  <h3
                    style={{
                      fontSize: '1rem',
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {project.name}
                  </h3>
                  <div className="flex gap-2" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn btn-icon btn-secondary"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/editor/${project.id}`);
                      }}
                      title="Edit project"
                      aria-label={`Edit ${project.name}`}
                    >
                      <Edit3 size={16} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-icon btn-secondary"
                      onClick={(e) => void handleDeleteProject(e, project.id)}
                      title="Delete project"
                      aria-label={`Delete ${project.name}`}
                      style={{ color: 'var(--color-error)' }}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>

                {/* Metadata Badges */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <span
                    style={{
                      fontSize: '0.75rem',
                      padding: '2px 8px',
                      borderRadius: '999px',
                      background: 'var(--color-bg-tertiary)',
                      color: 'var(--color-text-primary)',
                      border: '1px solid var(--color-border-primary)',
                    }}
                  >
                    {formatPaperBadge(project)}
                  </span>

                  {project.is_double_sided && (
                    <span
                      style={{
                        fontSize: '0.75rem',
                        padding: '2px 8px',
                        borderRadius: '999px',
                        background: 'var(--color-bg-tertiary)',
                        color: 'var(--color-text-secondary)',
                        border: '1px solid var(--color-border-primary)',
                      }}
                    >
                      Double-sided
                    </span>
                  )}

                  {envelopeBadge && (
                    <span
                      style={{
                        fontSize: '0.75rem',
                        padding: '2px 8px',
                        borderRadius: '999px',
                        background: 'var(--color-primary-subtle)',
                        color: 'var(--color-primary)',
                        border: '1px solid var(--color-border-primary)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                      }}
                    >
                      <Mail size={11} />
                      {envelopeBadge}
                    </span>
                  )}
                </div>

                <p
                  style={{
                    fontSize: '0.75rem',
                    color: 'var(--color-text-secondary)',
                    marginTop: 'auto',
                  }}
                >
                  Updated {new Date(project.updated_at).toLocaleDateString()}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {showNewDialog && (
        <NewProjectDialog
          onClose={() => setShowNewDialog(false)}
          onCreated={handleProjectCreated}
        />
      )}
    </div>
  );
}

export default HomePage;
