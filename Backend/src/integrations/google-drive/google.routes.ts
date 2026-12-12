import express from "express";
import { GoogleDriveController } from "./google.controller.js";
import { googleDriveService } from "./google.services.js";
import { requireAuth } from "../../middleware/require-auth.js";

const router = express.Router();
const controller = new GoogleDriveController(googleDriveService);

router.get("/connect", requireAuth, controller.connectToGoogleDrive.bind(controller));
router.get("/callback", requireAuth, controller.getGoogleDriveCallback.bind(controller));

export default router;
