export interface EmailRequest {
  recipient: string;
  subject: string;
  body: string;
  eventName: string;
  organizerName: string;
}

export interface EmailWithAttachmentRequest extends EmailRequest {
  certificate: Uint8Array;
}

export interface EmailResponse {
  success: boolean;
  /** True when the recipient unsubscribed from this organizer, so nothing was sent */
  skipped?: boolean;
  message_id?: string;
  recipient?: string;
  error?: string;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  email: string | null;
  csrf_token?: string;
}

export interface AuthLoginResponse {
  authorization_url: string;
  state: string;
  csrf_token: string;
  error?: string;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const updateCsrfToken = (_token: string) => {
  // Token is stored in localStorage by EmailView
};

function getCsrfToken(): string {
  if (typeof window === 'undefined') return '';
  return localStorage.getItem('csrf_token') || '';
}

function getAnalyticsHeaders(): Record<string, string> {
  // Lazily import to avoid circular deps — analytics service is tiny
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { getAnalyticsHeaders: _get } = require('@/services/analyticsService');
    return _get() as Record<string, string>;
  } catch {
    return {};
  }
}

export const emailService = {
  // Authentication endpoints
  async login(): Promise<AuthLoginResponse> {
    try {
      // Append visitor/session IDs so backend can record oauth_started
      let loginUrl = '/api/auth/login';
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { buildLoginUrl } = require('@/services/analyticsService');
        loginUrl = buildLoginUrl(loginUrl);
      } catch { /* analytics unavailable */ }

      const response = await fetch(loginUrl, {
        credentials: 'include'
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Login failed');
      return data;
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : 'Login failed');
    }
  },

  async getStatus(): Promise<AuthStatusResponse> {
    try {
      const response = await fetch('/api/auth/status', { 
        credentials: 'include'
      });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Status check failed');
      }

      return data;
    } catch (error) {
      throw new Error(
        error instanceof Error ? error.message : 'Status check failed'
      );
    }
  },

  async logout(): Promise<{ success: boolean }> {
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': getCsrfToken(),
        },
        credentials: 'include',
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Logout failed');
      }

      // ✅ Server handles cleanup; client doesn't need to do anything
      return data;
    } catch (error) {
      throw new Error(
        error instanceof Error ? error.message : 'Logout failed'
      );
    }
  },

  // Email sending with attachment
  async sendEmailWithAttachment(emailRequest: EmailWithAttachmentRequest): Promise<EmailResponse> {
    try {
      const formData = new FormData();
      
      // Add email fields
      formData.append('recipient', emailRequest.recipient);
      formData.append('subject', emailRequest.subject);
      formData.append('body', emailRequest.body);
      formData.append('event_name', emailRequest.eventName);
      formData.append('organizer_name', emailRequest.organizerName);
      
      // Add certificate as attachment
      const uint8Array = new Uint8Array(emailRequest.certificate);
      const pdfBlob = new Blob([uint8Array], { type: 'application/pdf' });
      formData.append('attachment', pdfBlob, 'certificate.pdf');

      // Send with CSRF token header
      const response = await fetch('/api/send-email', {
        method: 'POST',
        headers: {
          'X-CSRF-Token': getCsrfToken(),
          ...getAnalyticsHeaders(),
        },
        credentials: 'include',
        body: formData,
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Email sending failed');
      }

      return data;
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? error.message
          : 'Email sending failed'
      );
    }
  },
};
