import type { Metadata } from 'next';
import { createPageMetadata } from '@/lib/metadata';
import { PAGE_DATES } from '@/data/pageDates';
import { SEO_KEYWORDS } from '@/lib/seo-keywords';
import { UseCaseStructuredData } from '@/components/seo/UseCaseStructuredData';
import { SpeakableSchema } from '@/components/seo/SpeakableSchema';
import {
  GMAIL_SEND_HOW_TO_STEPS,
  GMAIL_SEND_PAGE_FAQS,
} from '@/data/gmailSendPageContent';

const PATH = '/send-certificates-with-gmail';

export const metadata: Metadata = createPageMetadata({
  title: 'Send Certificates to Participants with Gmail',
  description:
    'Send each event participant their personalized certificate PDF from your own Gmail account. Free, with an unsubscribe link in every email.',
  path: PATH,
  keywords: [...SEO_KEYWORDS.gmailSend],
  datePublished: PAGE_DATES['/send-certificates-with-gmail'].published,
  dateModified: PAGE_DATES['/send-certificates-with-gmail'].modified,
});

export default function GmailSendLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <UseCaseStructuredData
        breadcrumbLabel="Send Certificates via Gmail"
        path={PATH}
        faqs={GMAIL_SEND_PAGE_FAQS}
        howToName="How to send certificates to participants with Gmail"
        howToDescription="Generate personalized PDF certificates locally and send them as attachments from your own Gmail account using OAuth."
        howToSteps={GMAIL_SEND_HOW_TO_STEPS}
      />
      <SpeakableSchema path={PATH} cssSelectors={['h1', 'h2', '[data-speakable]']} />
      {children}
    </>
  );
}
