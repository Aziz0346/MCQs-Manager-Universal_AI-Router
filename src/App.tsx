import { useEffect } from "react";
import { Toaster } from "@/components/ui/toaster";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { GoogleOAuthProvider } from "@react-oauth/google";
import { DatasetProvider } from "@/contexts/DatasetContext";
import { ProgressProvider } from "@/hooks/useProgressTask";
import { RecalcProvider } from "@/contexts/RecalcContext";
import { DriveSyncQueueService } from "@/services/DriveSyncQueueService";
import { ThemeProvider } from "@/components/ThemeProvider";
import { AppShell } from "@/components/AppShell";
import Dashboard from "./pages/Dashboard";
import ImportCenter from "./pages/ImportCenter";
import QuestionBank from "./pages/QuestionBank";
import IntegrityCenter from "./pages/IntegrityCenter";
import ExportCenter from "./pages/ExportCenter";
import SettingsPage from "./pages/SettingsPage";
import ExamBuilder from "./pages/ExamBuilder";
import ExamSession from "./pages/ExamSession";
import ExamResults from "./pages/ExamResults";
import KnowledgeStudio from "./pages/KnowledgeStudio";
import KnowledgeHarvester from "./pages/KnowledgeHarvester";
import ExamIntelligence from "./pages/ExamIntelligence";
import NotFound from "./pages/NotFound";
import PipelineProcessor from "./pages/PipelineProcessor";

import { NotificationService } from "@/services/NotificationService";
import { useToast } from "@/hooks/use-toast";

const queryClient = new QueryClient();
const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_DRIVE_CLIENT_ID || "856703336588-ui8u1gnu0v2r58lbu4s7vtlmkgu3um94.apps.googleusercontent.com";

const GoogleOAuthWrapper = ({ children }: { children: React.ReactNode }) => {
  return <GoogleOAuthProvider clientId={GOOGLE_CLIENT_ID || "NOT_CONFIGURED"}>{children}</GoogleOAuthProvider>;
};

const App = () => {
  const { toast } = useToast();

  useEffect(() => {
    // Request notification permission on launch
    NotificationService.requestPermission();

    // Listen for global notification events from services (like PipelineDaemon)
    const handleNotification = (e: Event) => {
      const { message, type } = (e as CustomEvent).detail;
      toast({
        title: type === 'error' ? "System Alert" : "Notification",
        description: message,
        variant: type === 'error' ? "destructive" : "default",
      });
    };

    window.addEventListener('app-notification', handleNotification);
    return () => window.removeEventListener('app-notification', handleNotification);
  }, [toast]);

  return (
  <ThemeProvider defaultTheme="system">
  <GoogleOAuthWrapper>
    <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ErrorBoundary>
        <DatasetProvider>
          <ProgressProvider>
            <RecalcProvider>
              <Routes>
                {/* Exam session is full-screen — no AppShell */}
                <Route path="/exam/:id" element={<ExamSession />} />
                <Route path="/exam/:id/results" element={<ExamResults />} />
                {/* All other routes within AppShell */}
                <Route path="*" element={
                  <AppShell>
                    <Routes>
                      <Route path="/" element={<Dashboard />} />
                      <Route path="/import" element={<ImportCenter />} />
                      <Route path="/questions" element={<QuestionBank />} />
                      <Route path="/integrity" element={<IntegrityCenter />} />
                      <Route path="/export" element={<ExportCenter />} />
                      <Route path="/settings" element={<SettingsPage />} />
                      <Route path="/studio" element={<KnowledgeStudio />} />
                      <Route path="/harvester" element={<KnowledgeHarvester />} />
                      <Route path="/exam-builder" element={<ExamBuilder />} />
                      <Route path="/exam-intelligence" element={<ExamIntelligence />} />
                      <Route path="/pipeline" element={<PipelineProcessor />} />
                      <Route path="*" element={<NotFound />} />
                    </Routes>
                  </AppShell>
                } />
              </Routes>
            </RecalcProvider>
          </ProgressProvider>
        </DatasetProvider>
        </ErrorBoundary>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
  </GoogleOAuthWrapper>
  </ThemeProvider>
  );
};

export default App;
