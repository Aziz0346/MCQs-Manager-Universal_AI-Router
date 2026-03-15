
/**
 * NotificationService
 * 
 * Centralized service for browser-level and UI-level alerts.
 */
export class NotificationService {
  /**
   * Request permission for system-level desktop notifications
   */
  static async requestPermission() {
    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "default") {
      try {
        await Notification.requestPermission();
      } catch (err) {
        console.error("Failed to request notification permission:", err);
      }
    }
  }

  /**
   * Triggers a notification (UI toast + Browser notification)
   */
  static notify(message: string, type: 'info' | 'error' | 'success' = 'info') {
    // 1. UI-Based Alert (Console fallback for now, but logs for debugging)
    console.log(`[${type.toUpperCase()}] ${message}`);

    // If we have a global event or context for toasts, we would trigger it here.
    // Since we're using Shadcn UI in most pages, individual pages handle their own toasts,
    // but the Daemon needs a way to alert even if the user isn't on a specific page.
    
    // Dispatch a custom event for global toast listeners
    if (typeof window !== "undefined") {
      const event = new CustomEvent('app-notification', { 
        detail: { message, type } 
      });
      window.dispatchEvent(event);
    }

    // 2. System-Level Browser Notification (for background alerts)
    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
      try {
        new Notification("MCQs Manager Alert", {
          body: message,
          icon: "/favicon.ico", // Using favicon as fallback icon
          tag: "daemon-alert"   // Overwrites old notifications
        });
      } catch (err) {
        console.error("Failed to trigger browser notification:", err);
      }
    }
  }

  /**
   * Shorthand for error notifications
   */
  static error(message: string) {
    this.notify(message, 'error');
  }

  /**
   * Shorthand for success notifications
   */
  static success(message: string) {
    this.notify(message, 'success');
  }
}
