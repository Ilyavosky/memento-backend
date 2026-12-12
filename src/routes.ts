import { Router } from "express";
import { authRouter } from "./modules/auth/auth.routes.js";
import { workspacesRouter } from "./modules/workspaces/workspaces.routes.js";
import { invitationsRouter, workspaceInvitationsRouter } from "./modules/invitations/invitations.routes.js";
import { assetsRouter } from "./modules/assets/assets.routes.js";
import { jobsRouter } from "./modules/jobs/jobs.routes.js";
import { storyPlansRouter } from "./modules/story-plans/story-plans.routes.js";
import { deliverablesRouter } from "./modules/deliverables/deliverables.routes.js";
import { driveOAuthRouter, workspaceDriveRouter } from "./modules/drive/drive.routes.js";
import { publicStoriesRouter, workspaceShareRouter } from "./modules/share/share.routes.js";

export const apiRouter = Router();

apiRouter.use("/auth", authRouter);
apiRouter.use("/public/stories", publicStoriesRouter);
apiRouter.use("/invitations", invitationsRouter);
apiRouter.use("/workspaces/:workspaceId/invitations", workspaceInvitationsRouter);
apiRouter.use("/workspaces/:workspaceId/assets", assetsRouter);
apiRouter.use("/workspaces/:workspaceId/jobs", jobsRouter);
apiRouter.use("/workspaces/:workspaceId/story-plan", storyPlansRouter);
apiRouter.use("/workspaces/:workspaceId/deliverables", deliverablesRouter);
apiRouter.use("/workspaces/:workspaceId/share", workspaceShareRouter);
apiRouter.use("/workspaces/:workspaceId/drive", workspaceDriveRouter);
apiRouter.use("/drive/oauth", driveOAuthRouter);
apiRouter.use("/workspaces", workspacesRouter);
