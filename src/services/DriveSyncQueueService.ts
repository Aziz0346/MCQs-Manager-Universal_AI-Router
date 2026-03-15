import { DriveSyncEngine } from './DriveSyncEngine';

class DriveSyncQueue {
  private pendingSync = false;
  private syncTimer: NodeJS.Timeout | null = null;
  private driveToken: string | null = null;
  private isSyncing = false;

  constructor() {
    this.initNetworkListeners();
    this.checkOfflinePendingStatus();
  }

  public setToken(token: string | null) {
    this.driveToken = token;
    if (token && this.pendingSync && navigator.onLine) {
      this.triggerDebouncedSync();
    }
  }

  public markChanged() {
    this.pendingSync = true;
    localStorage.setItem('mcq_sync_pending', 'true');
    this.triggerDebouncedSync();
  }

  private initNetworkListeners() {
    window.addEventListener('online', () => {
      if (this.pendingSync && this.driveToken) {
        this.triggerDebouncedSync();
      }
    });
    
    // Listen to our custom local DB mutation events
    if (typeof window !== 'undefined') {
      window.addEventListener('db-change', () => {
        this.markChanged();
      });
    }
  }

  private checkOfflinePendingStatus() {
    const isPending = localStorage.getItem('mcq_sync_pending');
    if (isPending === 'true') {
      this.pendingSync = true;
    }
  }

  private triggerDebouncedSync() {
    if (!navigator.onLine || !this.driveToken) return;

    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
    }

    // Debounce for 10 seconds to collect bulk edits (like imports or AI generation)
    this.syncTimer = setTimeout(() => {
      this.performSync();
    }, 10000);
  }

  private async performSync() {
    if (this.isSyncing || !this.driveToken) return;
    
    this.isSyncing = true;
    const engine = new DriveSyncEngine(this.driveToken);
    
    try {
      console.log('Auto-syncing to Google Drive...');
      await engine.pushLocalToDrive();
      this.pendingSync = false;
      localStorage.removeItem('mcq_sync_pending');
      console.log('Auto-sync complete.');
    } catch (error) {
      console.error('Auto-sync failed. Will retry later.', error);
      // Keep pendingSync true
    } finally {
      this.isSyncing = false;
    }
  }
}

export const DriveSyncQueueService = new DriveSyncQueue();
