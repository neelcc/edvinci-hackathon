# LearnMaxing

**Learn → Practice → Recall**

LearnMaxing is an AI-powered learning platform that helps students understand concepts using their own study materials, test their knowledge, and identify gaps in their understanding.

## Features

### 1. Learn
- Import study notes from Google Drive.
- Ask questions about uploaded documents.
- Get AI-generated explanations using RAG.
- View source citations to verify answers.

### 2. Practice
- Generate MCQ tests from documents, chapters, or previous conversations.
- Get scores and explanations after submission.
- Identify weak concepts and take targeted retests.

### 3. Recall
- Explain concepts to a curious AI tutor through real-time voice conversations.
- Answer follow-up questions to test your understanding.
- Receive feedback on correct explanations, misconceptions, and missing concepts.

### 4. Home
- View recent learning activity.
- Track Practice and Recall results.
- Quickly access learning features.

## Tech Stack

### Frontend
- **React + TypeScript** — User interface.
- **Vite** — Frontend development and build tool.
- **Tailwind CSS + shadcn/ui** — Styling and UI components.
- **WebSockets + Web Audio API** — Real-time voice interaction.

### Backend
- **Node.js + Express + TypeScript** — REST APIs and application logic.
- **PostgreSQL + Prisma** — Database and ORM.
- **Better Auth** — Authentication and Google OAuth.
- **Google Drive API** — Importing study documents.
- **Docling** — Document parsing and extraction.
- **Qdrant** — Vector database for semantic search.
- **Gemini Embeddings** — Document embeddings.
- **Ollama** — Local LLM for learning, quizzes, and evaluation.
- **Gemini Live API** — Real-time voice conversations.
- **LangGraph** — RAG workflow orchestration.

## How It Works

1. **Upload:** Students import their notes from Google Drive.
2. **Process:** Documents are parsed, divided into chunks, and indexed in Qdrant.
3. **Learn:** Students ask questions and receive document-grounded answers.
4. **Practice:** Students generate MCQs and improve through targeted retests.
5. **Recall:** Students teach concepts to an AI tutor and receive feedback.

## Project Structure

```text
SnowCode/
├── frontend/       # React application
└── Backend/        # Node.js APIs, AI services, and database
```

## Goal

**Getting answers is not the same as understanding.**

LearnMaxing helps students move beyond reading answers toward actively learning, practicing, and explaining concepts.
