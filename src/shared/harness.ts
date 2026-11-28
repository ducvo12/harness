export interface ApprovalRequest {
  id: string
  requestId: string
  agentId: string
  kind: 'write' | 'terminal' | 'mcp'
  title: string
  detail: string
}
