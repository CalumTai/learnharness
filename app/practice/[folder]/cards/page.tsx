import { QuestionCards } from "@/components/question-cards";

/** LOCAL PATCH (practice-cards): the question-card flipper of a practice folder. */
export default async function QuestionCardsPage({ params }: { params: Promise<{ folder: string }> }) {
	const { folder } = await params;
	return <QuestionCards folder={folder} />;
}
