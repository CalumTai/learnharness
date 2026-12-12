import {
	askCourseOrchestratorFromChat, courseEvidenceFromChat, messageCourseOrchestratorFromChat, readCourseSessionFromChat,
	saveExamProfileFromChat, startPracticeFromChat, updatePlanFromChat, updateWeaknessMapFromChat,
} from "./practice.ts";
import { addQuestionsFromChat, classifySourcesFromChat, makePaperFromChat, recordAttemptFromChat, scanSourcesFromChat, searchBankFromChat, viewScanFromChat } from "./practice-bank.ts";
import { savePaperCards } from "./practice-cards.ts";
import type { PracticeHandlers } from "../agent/tools/practice-orchestrator.ts";

/** LOCAL PATCH (practice-orchestrator): the Exam Practice Orchestrator's
 * tool bodies, closed over its chat id. */
export function practiceHandlersFor(chatId: string, kick: (chatId: string, prompt: string) => void): PracticeHandlers {
	return {
		courseEvidence: (i) => courseEvidenceFromChat(chatId, i),
		readCourseSession: (i) => readCourseSessionFromChat(chatId, i),
		askCourse: (i) => askCourseOrchestratorFromChat(chatId, i),
		messageCourse: (i) => messageCourseOrchestratorFromChat(chatId, i),
		saveExam: (i) => saveExamProfileFromChat(chatId, i),
		updateMap: (i) => updateWeaknessMapFromChat(chatId, i),
		updatePlan: (i) => updatePlanFromChat(chatId, i),
		startPractice: (i) => startPracticeFromChat(chatId, i, kick),
		scanSources: (i) => scanSourcesFromChat(chatId, i),
		classifySources: (i) => classifySourcesFromChat(chatId, i),
		addQuestions: (i) => addQuestionsFromChat(chatId, i),
		searchBank: (i) => searchBankFromChat(chatId, i),
		makePaper: (i) => makePaperFromChat(chatId, i),
		viewScan: (i) => viewScanFromChat(chatId, i),
		recordAttempt: (i) => recordAttemptFromChat(chatId, i),
		savePaperCards: (i) => savePaperCards(chatId, i),
	};
}
