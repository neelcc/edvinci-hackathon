import express from "express";
import { GoogleDriveController } from "./google.controller.js";
import { asyncWrapper } from "../../utils/wrapper.js";
import { GoogleDriveService } from "./google.services.js";
import { requireAuth } from "../../middleware/require-auth.js";

const router = express.Router();
const googleDriveService = new GoogleDriveService();
const googleDriveController = new GoogleDriveController(googleDriveService);



router.get("/connect",requireAuth ,asyncWrapper(googleDriveController.connectToGoogleDrive));
router.get("/callback", requireAuth ,asyncWrapper(googleDriveController.getGoogleDriveCallback));

export default router;