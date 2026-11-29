import { ApiError } from './api';

const MESSAGES: Record<string, string> = {
  invalid_credentials: 'E-mail ou senha incorretos.',
  invalid_token: 'Este link expirou ou já foi usado. Peça um novo.',
  mail_unavailable: 'A recuperação de senha por e-mail ainda não está disponível. Fale com o suporte.',
  // Instagram login results (?instagram=erro&motivo=…)
  estado_invalido: 'A conexão expirou ou já foi usada. Tente de novo.',
  permissao_publicacao: 'É preciso permitir a publicação de conteúdo.',
  conta_nao_profissional: 'Use uma conta profissional (comercial ou de criador).',
  ja_conectada: 'Esta conta já está conectada a outro parceiro.',
  plano_sem_instagram: 'Seu plano não inclui Instagram Stories.',
  falha_meta: 'O Instagram não respondeu. Tente de novo em alguns minutos.',
  unauthenticated: 'Sua sessão expirou. Entre de novo.',
  forbidden: 'Você não tem acesso a esta área.',
  not_found: 'Não encontrado.',
  invalid_request: 'Confira os campos e tente de novo.',
  email_taken: 'Este e-mail já está cadastrado.',
  slug_taken: 'Este endereço já está em uso por outro parceiro.',
  invalid_plan: 'Escolha um plano ativo.',
  invalid_period: 'A data de término precisa ser igual ou posterior à de início.',
  media_required: 'Envie uma imagem ou um vídeo antes de enviar para aprovação.',
  invalid_state: 'A situação mudou enquanto você olhava. Atualize a página.',
  unsupported_media: 'Formato não aceito. Use JPEG, PNG, WebP ou vídeo MP4 (H.264).',
  file_too_large: 'O arquivo é maior que o limite permitido.',
  file_required: 'Escolha um arquivo.',
  invalid_document: 'CPF ou CNPJ inválido. Confira os números.',
  document_taken: 'Já existe um anunciante com este CPF/CNPJ.',
  advertiser_archived: 'Este anunciante está arquivado. Desarquive-o para criar assinaturas.',
  invalid_limits: 'O plano precisa permitir ao menos um vídeo ou uma imagem.',
  plan_limit: 'O plano desta assinatura não tem mais vagas para esse tipo de mídia.',
  video_too_long: 'O vídeo é mais longo do que o plano permite.',
  has_subscriptions: 'Este anunciante tem assinaturas; arquive em vez de excluir.',
  youtube_terms_required: 'Para ligar o modo YouTube numa TV, confirme antes o termo em Configurações → Modo YouTube.',
  invalid_playlist: 'Endereço de playlist inválido. Copie o endereço com "list=" da playlist no YouTube (mixes automáticos não servem).',
  duplicate_playlist: 'Essa playlist já está na lista.',
  invalid_feed_url: 'Endereço do feed inválido. Use um endereço https completo.',
  feed_key_required: 'Informe a chave do feed.',
  no_feed: 'Esta campanha ainda não tem feed configurado.',
  storage_full: 'O servidor está sem espaço para novos arquivos. Avise o administrador.',
};

/** The message for an error code the API sent outside a JSON error (e.g. in a redirect). */
export function codeMessage(code: string): string {
  return MESSAGES[code] ?? 'Algo deu errado. Tente de novo.';
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Muitas tentativas. Aguarde um pouco e tente de novo.';
    return MESSAGES[err.code] ?? 'Algo deu errado. Tente de novo.';
  }
  return 'Algo deu errado. Tente de novo.';
}
