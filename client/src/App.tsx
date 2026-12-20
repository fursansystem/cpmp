import React, { Suspense, useEffect, useRef, useState } from "react";
import { Switch, Route, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { useQuery, defaultShouldDehydrateQuery } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/app-sidebar";
import { AppHeader } from "@/components/app-header";
import { LoginSummary } from "@/components/login-summary";
import { ThemeProvider } from "@/components/theme-provider";
import { LanguageProvider } from "@/lib/language-provider";
import { AuthProvider, RequireAuth, useAuth } from "@/lib/auth";
import { lazyWithPreload, useGlobalRoutePreloader } from "@/lib/route-preloader";
import type { TeamMember, Organization, UserTeamMember } from "@shared/schema";

const Home = lazyWithPreload(() => import("@/pages/home"), ["/", "/dashboard"]);
const Projects = lazyWithPreload(() => import("@/pages/projects"), "/projects");
const ProjectDetail = lazyWithPreload(() => import("@/pages/project-detail"), "/projects/:projectId");
const ProjectStorage = lazyWithPreload(() => import("@/pages/ProjectStorage"), "/projects/:projectId/storage");
const ProjectRequests = lazyWithPreload(() => import("@/pages/project-requests"), "/projects/:projectId/requests");
const MySpace = lazyWithPreload(() => import("@/pages/MySpace"), ["/my-space", "/tasks"]);
const Organizations = lazyWithPreload(() => import("@/pages/organizations"), "/organizations");
const Team = lazyWithPreload(() => import("@/pages/team"), "/team");
const Budget = lazyWithPreload(() => import("@/pages/budget"), "/budget");
const Documents = lazyWithPreload(() => import("@/pages/documents"), "/documents");
const AuditLog = lazyWithPreload(() => import("@/pages/audit-log"), "/audit-log");
const Settings = lazyWithPreload(() => import("@/pages/settings"), "/settings");
const About = lazyWithPreload(() => import("@/pages/about"), "/settings/about");
const Webhooks = lazyWithPreload(() => import("@/pages/webhooks"), "/settings/webhooks");
const Admin = lazyWithPreload(() => import("@/pages/admin"), "/admin");
const ListLibrary = lazyWithPreload(() => import("@/pages/list-library"), "/list-library");
const WorkList = lazyWithPreload(() => import("@/pages/work-list"), "/work-list");
const Checklist = lazyWithPreload(() => import("@/pages/checklist"), "/checklist");
const ActivityChecklistLink = lazyWithPreload(() => import("@/pages/activity-checklist-link"), "/activity-checklist-link");
const CreateWirRequest = lazyWithPreload(() => import("@/pages/create-wir-request"), "/create-wir/:activityId");
const RequestDetail = lazyWithPreload(() => import("@/pages/request-detail"), "/requests/:requestId");
const Notifications = lazyWithPreload(() => import("@/pages/notifications"), "/notifications");
const ProjectDeliveries = lazyWithPreload(() => import("@/pages/ProjectDeliveries"), "/projects/:projectId/deliveries");
const ProjectPurchaseOrders = lazyWithPreload(() => import("@/pages/ProjectPurchaseOrders"), "/projects/:projectId/purchase-orders");
const ProjectCreateRfq = lazyWithPreload(() => import("@/pages/ProjectCreateRfq"), "/projects/:projectId/rfqs/new");
const ProjectCreatePo = lazyWithPreload(() => import("@/pages/ProjectCreatePo"), "/projects/:projectId/purchase-orders/new");
const ProjectPurchaseOrderDetail = lazyWithPreload(() => import("@/pages/ProjectPurchaseOrderDetail"), "/projects/:projectId/purchase-orders/:poId");
const ProjectWarehouse = lazyWithPreload(() => import("@/pages/ProjectWarehouse"), "/projects/:projectId/warehouse");
const ProjectRfqDetail = lazyWithPreload(() => import("@/pages/ProjectRfqDetail"), "/projects/:projectId/rfqs/:rfqId");
const ProjectMaterialGallery = lazyWithPreload(() => import("@/pages/ProjectMaterialGallery"), "/projects/:projectId/material-gallery");
const ProjectSnagList = lazyWithPreload(() => import("@/pages/ProjectSnagList"), "/projects/:projectId/snag-list");
const ProjectProgressMatrix = lazyWithPreload(() => import("@/pages/ProjectProgressMatrix"), "/projects/:projectId/progress-matrix");
const ProjectSubcontractors = lazyWithPreload(() => import("@/pages/ProjectSubcontractors"), "/projects/:projectId/subcontractors");
const ProjectWorkflow = lazyWithPreload(() => import("@/pages/ProjectWorkflow"), "/projects/:projectId/workflow");
const SubcontractorCertificateDetail = lazyWithPreload(() => import("@/pages/SubcontractorCertificateDetail"), "/payments/certificates/:id");
const Payments = lazyWithPreload(() => import("@/pages/Payments"), "/payments");
const Permits = lazyWithPreload(() => import("@/pages/Permits"), "/permits");
const Services = lazyWithPreload(() => import("@/pages/Services"), "/services");
const PermitDetail = lazyWithPreload(() => import("@/pages/PermitDetail"), "/permits/:id");
const UnitHandover = lazyWithPreload(() => import("@/pages/UnitHandover"), "/handover");
const UnitHandoverDetail = lazyWithPreload(() => import("@/pages/UnitHandoverDetail"), "/handover/:id");
const Reports = lazyWithPreload(() => import("@/pages/Reports"), "/reports");
const Login = lazyWithPreload(() => import("@/pages/login"), "/login");
const ForgotPassword = lazyWithPreload(() => import("@/pages/forgot-password"), "/forgot-password");
const ResetPassword = lazyWithPreload(() => import("@/pages/reset-password"), "/reset-password");
const AcceptInvitation = lazyWithPreload(() => import("@/pages/accept-invitation"), "/accept-invitation");
const Invitations = lazyWithPreload(() => import("@/pages/invitations"), "/invitations");
const NotFound = lazyWithPreload(() => import("@/pages/not-found"));

function PageFallback() {
  const [showSpinner, setShowSpinner] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setShowSpinner(true), 180);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div className="relative min-h-[40vh] w-full">
      <div className="fixed top-0 inset-x-0 z-50 h-0.5 bg-primary/20 overflow-hidden pointer-events-none">
        <div className="h-full w-1/3 bg-primary animate-pulse" />
      </div>
      {showSpinner && (
        <div className="flex items-center justify-center min-h-[40vh] p-8">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-primary border-t-transparent" />
        </div>
      )}
    </div>
  );
}

const persister = createSyncStoragePersister({
  storage: window.localStorage,
});

// Background data & route preloader - warms up core data and route chunks during idle time after login
function BackgroundDataPreloader() {
  const { user } = useAuth();
  const [location] = useLocation();

  useGlobalRoutePreloader(!!user, location);
  
  // Check if user is an admin who needs team member links
  const isAdmin = user?.role === "super_admin" || user?.role === "org_admin" || user?.role === "developer_admin";
  
  // Preload team members data in background
  useQuery<TeamMember[]>({
    queryKey: ["/api/team"],
    enabled: !!user,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
  
  // Preload organizations data in background
  useQuery<Organization[]>({
    queryKey: ["/api/organizations"],
    enabled: !!user,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
  
  // Preload user-team-members associations for admins
  useQuery<UserTeamMember[]>({
    queryKey: ["/api/user-team-members"],
    enabled: !!user && isAdmin,
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
  
  return null;
}

function ProtectedRoutes() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Switch>
      <Route path="/" component={Home} />
      <Route path="/dashboard" component={Home} />
      <Route path="/projects" component={Projects} />
      <Route path="/projects/:projectId/warehouse" component={ProjectWarehouse} />
      <Route path="/projects/:projectId/deliveries">{() => <ProjectDeliveries />}</Route>
      <Route path="/projects/:projectId/purchase-orders/new" component={ProjectCreatePo} />
      <Route path="/projects/:projectId/purchase-orders/:poId" component={ProjectPurchaseOrderDetail} />
      <Route path="/projects/:projectId/purchase-orders" component={ProjectPurchaseOrders} />
      <Route path="/projects/:projectId/rfqs/new" component={ProjectCreateRfq} />
      <Route path="/projects/:projectId/rfqs/:rfqId" component={ProjectRfqDetail} />
      <Route path="/projects/:projectId/material-gallery" component={ProjectMaterialGallery} />
      <Route path="/projects/:projectId/snag-list" component={ProjectSnagList} />
      <Route path="/projects/:projectId/progress-matrix" component={ProjectProgressMatrix} />
      <Route path="/projects/:projectId/subcontractors" component={ProjectSubcontractors} />
      <Route path="/projects/:projectId/workflow" component={ProjectWorkflow} />
      <Route path="/projects/:projectId/storage" component={ProjectStorage} />
      <Route path="/projects/:projectId/requests" component={ProjectRequests} />
      <Route path="/projects/:projectId" component={ProjectDetail} />
      <Route path="/payments/certificates/:id" component={SubcontractorCertificateDetail} />
      <Route path="/payments" component={Payments} />
      <Route path="/permits/:id" component={PermitDetail} />
      <Route path="/permits" component={Permits} />
      <Route path="/handover/:id" component={UnitHandoverDetail} />
      <Route path="/handover" component={UnitHandover} />
      <Route path="/services" component={Services} />
      <Route path="/reports" component={Reports} />
      <Route path="/my-space" component={MySpace} />
      <Route path="/tasks" component={MySpace} />
      <Route path="/organizations" component={Organizations} />
      <Route path="/invitations" component={Invitations} />
      <Route path="/team" component={Team} />
      <Route path="/budget" component={Budget} />
      <Route path="/documents" component={Documents} />
      <Route path="/audit-log" component={AuditLog} />
      <Route path="/settings" component={Settings} />
      <Route path="/settings/about" component={About} />
      <Route path="/settings/webhooks" component={Webhooks} />
      <Route path="/admin" component={Admin} />
      <Route path="/list-library" component={ListLibrary} />
      <Route path="/work-list" component={WorkList} />
      <Route path="/checklist" component={Checklist} />
      <Route path="/activity-checklist-link" component={ActivityChecklistLink} />
      <Route path="/create-wir/:activityId" component={CreateWirRequest} />
      <Route path="/requests/:requestId" component={RequestDetail} />
      <Route path="/notifications" component={Notifications} />
      <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function AppLayout() {
  const [location] = useLocation();
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (mainRef.current) {
      mainRef.current.scrollTo(0, 0);
    }
  }, [location]);

  const style = {
    "--sidebar-width": "16rem",
    "--sidebar-width-icon": "4.5rem",
  };

  return (
    <RequireAuth>
      <BackgroundDataPreloader />
      <LoginSummary />
      <SidebarProvider className="h-svh overflow-hidden" style={style as React.CSSProperties} defaultOpen={false}>
        <div className="flex h-svh w-full overflow-hidden bg-[#F8FAFC] dark:bg-background">
          <AppSidebar />
          <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
            <AppHeader />
            <main ref={mainRef} className="flex-1 min-h-0 w-full overflow-auto">
              <ProtectedRoutes />
            </main>
          </div>
        </div>
      </SidebarProvider>
    </RequireAuth>
  );
}

function Router() {
  const [location] = useLocation();
  
  if (location === "/login") {
    return <Login />;
  }
  
  if (location === "/forgot-password") {
    return <ForgotPassword />;
  }
  
  if (location.startsWith("/reset-password")) {
    return <ResetPassword />;
  }

  // Public: an invited organization registers itself from the emailed link
  if (location.startsWith("/accept-invitation")) {
    return <AcceptInvitation />;
  }
  
  return <AppLayout />;
}

function App() {
  return (
    <PersistQueryClientProvider 
      client={queryClient}
      persistOptions={{
        persister,
        maxAge: 1000 * 60 * 60 * 24, // 24 hours caching
        dehydrateOptions: {
          // large queries (e.g. the progress matrix) opt out of localStorage with meta.persist = false
          shouldDehydrateQuery: (query) => query.meta?.persist !== false && defaultShouldDehydrateQuery(query),
        },
      }}
    >
      <LanguageProvider>
        <TooltipProvider>
          <ThemeProvider>
            <AuthProvider>
              <Suspense fallback={<PageFallback />}>
                <Router />
              </Suspense>
              <Toaster />
            </AuthProvider>
          </ThemeProvider>
        </TooltipProvider>
      </LanguageProvider>
    </PersistQueryClientProvider>
  );
}

export default App;

