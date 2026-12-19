import { lazy, Suspense, useState } from 'react';
import { DashboardPage } from './pages/DashboardPage';
import { ServerDetailPage } from './pages/ServerDetailPage';
import { SettingsPage } from './pages/SettingsPage';
import { Layout } from './components/Layout';
import { CreateServerModal } from './components/CreateServerModal';
import { ConfirmProvider } from './components/ConfirmDialog';

const ImportServerModal = lazy(() =>
  import('./components/ImportServerModal').then((m) => ({ default: m.ImportServerModal }))
);
const RemoteServerWizardModal = lazy(() =>
  import('./components/RemoteServerWizardModal').then((m) => ({ default: m.RemoteServerWizardModal }))
);
const JavaManagerModal = lazy(() =>
  import('./components/JavaManagerModal').then((m) => ({ default: m.JavaManagerModal }))
);

export default function App() {
  const [page, setPage] = useState<'dashboard' | 'settings'>('dashboard');
  const [selectedServerId, setSelectedServerId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showRemoteWizard, setShowRemoteWizard] = useState(false);
  const [importInitialPath, setImportInitialPath] = useState<string | null | undefined>(undefined);
  const [javaModalMajor, setJavaModalMajor] = useState<number | undefined | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  const activeNav = selectedServerId ? 'server' : page;

  return (
    <ConfirmProvider>
      <Layout
      activeNav={activeNav}
      onNavigate={(target) => {
        setSelectedServerId(null);
        setPage(target);
      }}
      onOpenJava={() => setJavaModalMajor(undefined)}
    >
      {selectedServerId ? (
        <ServerDetailPage
          serverId={selectedServerId}
          onBack={() => setSelectedServerId(null)}
          onDeleted={() => {
            setSelectedServerId(null);
            setRefreshTrigger((n) => n + 1);
          }}
          onOpenJavaManager={(major) => setJavaModalMajor(major)}
        />
      ) : page === 'settings' ? (
        <SettingsPage />
      ) : (
        <DashboardPage
          onSelectServer={(id) => setSelectedServerId(id)}
          onOpenCreate={() => setShowCreate(true)}
          onOpenImport={(p) => setImportInitialPath(p ?? null)}
          onOpenRemote={() => setShowRemoteWizard(true)}
          onOpenJavaManager={(major) => setJavaModalMajor(major)}
          refreshTrigger={refreshTrigger}
        />
      )}

      {showCreate && (
        <CreateServerModal
          onClose={() => setShowCreate(false)}
          onCreated={(srv) => {
            setShowCreate(false);
            setRefreshTrigger((n) => n + 1);
            setSelectedServerId(srv.id);
          }}
          onOpenJavaManager={(major) => setJavaModalMajor(major)}
        />
      )}

      <Suspense fallback={null}>
        {importInitialPath !== undefined && (
          <ImportServerModal
            initialPath={importInitialPath}
            onClose={() => setImportInitialPath(undefined)}
            onImported={(srv) => {
              setImportInitialPath(undefined);
              setRefreshTrigger((n) => n + 1);
              setSelectedServerId(srv.id);
            }}
          />
        )}

        {showRemoteWizard && (
          <RemoteServerWizardModal
            onClose={() => setShowRemoteWizard(false)}
            onCreated={(srv) => {
              setShowRemoteWizard(false);
              setRefreshTrigger((n) => n + 1);
              setSelectedServerId(srv.id);
            }}
          />
        )}

        {javaModalMajor !== null && (
          <JavaManagerModal
            highlightMajor={javaModalMajor}
            onClose={() => setJavaModalMajor(null)}
          />
        )}
      </Suspense>
    </Layout>
    </ConfirmProvider>
  );
}
