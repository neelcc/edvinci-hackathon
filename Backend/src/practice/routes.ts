import express from "express";
import { requireAuth } from "../middleware/require-auth.js";
import { PracticeController } from "./controller.js";

const router = express.Router();
const controller = new PracticeController();
const root = "/:documentId/practice";
const assessments = root + "/assessments";
const item = assessments + "/:id";
router.use(root, requireAuth);
router.get(root + "/sections", controller.sections);
router.post(assessments, controller.create);
router.get(assessments, controller.list);
router.get(item, controller.get);
router.post(item + "/submit", controller.submit);
router.get(item + "/results", controller.results);
router.post(item + "/retest", controller.retest);
export default router;
