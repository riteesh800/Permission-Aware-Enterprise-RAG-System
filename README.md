# Permission-Aware RAG System

A sophisticated Retrieval-Augmented Generation (RAG) system with built-in Role-Based Access Control (RBAC). It provides separate portals for Administrators and Employees, enforcing strict access controls on both document management and query retrieval.

## Overview

This project implements a full-stack, secure RAG platform where organizational documents are ingested, vectorized, and securely queried. The system is designed to ensure that users can only retrieve information from documents they are authorized to access.

## Key Features

*   **Role-Based Access Control (RBAC) & Multi-Tenancy:** Distinct `ADMIN` and `EMPLOYEE` roles with tenant isolation, department-scoped roles, group/user ACLs, and explicit `DENY_READ` override.
*   **Vector Search Engine & Hybrid Retrieval:** Leverages PostgreSQL with `pgvector` (or SQLite JSON vector storage) combined with Okapi BM25 lexical search, Reciprocal Rank Fusion, and optional keyword/cross-encoder reranking.
*   **Comprehensive Document Support:** Parses and ingests PDF, DOCX (with heading section titles), XLSX (multi-sheet), CSV, TXT, and MD files (powered by `mupdf`, `jszip`/`fast-xml-parser`, `exceljs`, and `csv-parse`).
*   **Admin Dashboard:** Interfaces for managing users, departments, document uploads/ingestion/re-indexing/ACLs, and viewing system-wide audit logs.
*   **Employee Chat Interface:** Conversational interface for employees with session history, citations, authorized document downloads, and support for Ollama, OpenAI-compatible, or extractive LLM providers.
*   **Audit Logging:** Tracks all critical user actions and system events for security and compliance.
*   **Secure Authentication:** JWT-based authentication with Argon2id password hashing, refresh token rotation, double-submit CSRF protection, rate limiting, login throttling, and Gmail SMTP OTP flows.

## Tech Stack

### Frontend
*   **Framework:** React 18 with TypeScript
*   **Build Tool:** Vite
*   **Routing:** React Router DOM

### Backend
*   **Runtime & Framework:** Node.js (v24+) with Fastify 5 and TypeScript
*   **Database Drivers:** Built-in `node:sqlite` (SQLite) and `pg` + `pgvector` (PostgreSQL)
*   **Authentication & Security:** `@node-rs/argon2`, `jsonwebtoken`, double-submit CSRF, `nodemailer`
*   **ML / Embeddings & Reranking:** `@huggingface/transformers` (ONNX Runtime), Hash embeddings, OpenAI-compatible APIs
*   **Testing:** Vitest

## Getting Started

### Prerequisites
*   Node.js (v24+ for built-in `node:sqlite`)
*   PostgreSQL with `pgvector` (optional — SQLite works out of the box via `DATABASE_URL=sqlite:///./rag.db`)

### Backend Setup

1.  Navigate to the backend directory:
    ```bash
    cd backend
    ```
2.  Install dependencies:
    ```bash
    npm install
    ```
3.  Configure Environment Variables:
    *   Copy `.env.example` to `.env` if needed and configure `DATABASE_URL`, `LLM_PROVIDER`, `EMBEDDING_PROVIDER`, and SMTP settings.
4.  Initialize Database Schema (optional; also runs automatically on startup):
    ```bash
    npm run migrate
    ```
5.  Seed Development Demo Data (optional):
    ```bash
    npm run seed
    ```

### Frontend Setup

1.  Navigate to the frontend directory:
    ```bash
    cd frontend
    ```
2.  Install dependencies:
    ```bash
    npm install
    ```

## Running the Application

### 1. Run the Backend Server
```bash
cd backend
npm run dev
```
*The backend API will be available at `http://localhost:8000`.*

### 2. Run the Frontend Server
```bash
cd frontend
npm run dev
```
*The frontend application will be available at `http://localhost:5173`.*

## Running Tests

```bash
cd backend
npm test
```

## Project Structure

```text
├── backend/
│   ├── src/
│   │   ├── api/           # Fastify API routes (auth, chat, admin, employee)
│   │   ├── auth/          # Authentication & session/cookie/CSRF services
│   │   ├── authorization/ # RBAC/ABAC/multi-tenant ACL enforcement
│   │   ├── audit/         # Audit logging service
│   │   ├── chat/          # Conversational RAG orchestration
│   │   ├── chunking/      # Text & tabular chunk splitters
│   │   ├── embeddings/    # Hash, local ONNX, and OpenAI-compatible embeddings
│   │   ├── ingestion/     # Malware scanning & PDF/DOCX/XLSX/CSV/TXT parsers
│   │   ├── llm/           # Extractive, Ollama, and OpenAI-compatible LLM providers
│   │   ├── reranking/     # Keyword and local cross-encoder rerankers
│   │   ├── retrieval/     # Vector store (pgvector + JSON), BM25, RRF, context
│   │   ├── security/      # Argon2id, JWT, rate limiting, login throttle
│   │   ├── services/      # Gmail SMTP OTP email service
│   │   ├── config.ts
│   │   ├── database.ts
│   │   ├── app.ts
│   │   └── index.ts
│   ├── tests/             # Unit, integration, security, and E2E Vitest suite
│   ├── package.json
│   └── tsconfig.json
├── frontend/
│   ├── src/               # React frontend source code
│   ├── package.json
│   └── ...
└── package.json
```
