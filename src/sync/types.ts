import type { ChatTemplateName } from '../utils/chatTemplates';

export type CatalogModelOrigin = 'studio-official' | 'colab-custom';
export type CatalogModelStatus = 'available' | 'coming_soon' | 'deprecated';

export interface CatalogRecommendedParams {
  n_ctx?: number;
  n_threads?: number;
  temperature?: number;
  top_p?: number;
  min_p?: number;
  repeat_penalty?: number;
  max_tokens?: number;
  cache_type_k?: 'f16' | 'q8_0' | 'q4_0';
  cache_type_v?: 'f16' | 'q8_0' | 'q4_0';
}

/**
 * Contract shared 1:1 with MiLLM-Web (`https://millm-studio-web.web.app/catalog.json`).
 */
export interface CatalogModel {
  id: string;
  name: string;
  version: string;
  origin: CatalogModelOrigin;
  status: CatalogModelStatus;
  quant: string;
  size_bytes: number;
  sha256: string;
  url: string;
  chat_template: ChatTemplateName | string;
  recommended_params: CatalogRecommendedParams;
  min_ram_gb: number;
  description: string;
  deep_link: string;
  mmproj_url?: string;
  mmproj_sha256?: string;
  mmproj_size_bytes?: number;
  tags?: string[];
}

export interface CatalogDocument {
  schema_version: string;
  updated_at: string;
  studio_url: string;
  models: CatalogModel[];
}

/**
 * Contract shared 1:1 with MiLLM-Studio Colab Live QR cell:
 * millmbox://import?name=<urlenc>&quant=<quant>&url=<https_urlenc>&size=<bytes>&sha256=<64hex>&template=<template>&source=colab-live
 */
export interface ColabImportPayload {
  kind: 'import';
  name: string;
  quant: string;
  url: string;
  domain: string;
  sizeBytes: number;
  sha256: string;
  template: ChatTemplateName;
  source: 'colab-live' | 'studio-official' | 'url';
  version: string;
  mmprojUrl?: string;
  mmprojSha256?: string;
  mmprojSizeBytes?: number;
}

/**
 * Contract shared 1:1 with MiLLM-Web deep links:
 * millmbox://catalog?modelId=<id>&quant=<quant>
 */
export interface CatalogDeepLinkPayload {
  kind: 'catalog';
  modelId: string;
  quant?: string;
}

export type ParsedDeepLink = ColabImportPayload | CatalogDeepLinkPayload;

export interface DeepLinkParseResult {
  ok: true;
  payload: ParsedDeepLink;
}

export interface DeepLinkParseError {
  ok: false;
  error: string;
}

export type DeepLinkOutcome = DeepLinkParseResult | DeepLinkParseError;
