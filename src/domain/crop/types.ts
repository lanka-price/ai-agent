export type CropSessionStatus =
  | "ACTIVE"
  | "WAITING_FOR_USER"
  | "RESUMING"
  | "RESOLVED"
  | "PARTIALLY_RESOLVED"
  | "UNRESOLVED"
  | "EXPERT_ESCALATION"
  | "EXPIRED";

export interface CropObservationModel {
  cropId?: string;
  rawCropName?: string;
  symptoms: string[];
  affectedPlantParts: string[];
  growthStage?: string;
  distribution?: string;
  onset?: string;
  progression?: string;
  pestSightings?: string[];
  environmentalContext?: string[];
  imageEvidenceIds?: string[];
  location?: string;
  confidenceByField: Record<string, number>;
}

export type CropHypothesisCategory = "disease" | "pest" | "nutrient" | "environmental" | "physiological" | "unknown";
export type CropHypothesisStatus = "candidate" | "supported" | "weakened" | "rejected";
export type ConfidenceBand = "low" | "medium" | "high";

export interface CropHypothesisModel {
  id: string;
  label: string;
  category: CropHypothesisCategory;
  supportingEvidenceIds: string[];
  contradictingEvidenceIds: string[];
  missingDiscriminators: string[];
  status: CropHypothesisStatus;
  confidenceBand: ConfidenceBand;
}

export interface CropCheckpointRecord {
  sessionId: string;
  threadId: string;
  stateVersion: number;
  graphNode: string;
  status: CropSessionStatus;
  serializedState: unknown;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export class StaleSessionVersionError extends Error {
  readonly code = "STALE_SESSION_VERSION";
  constructor(public readonly sessionId: string, public readonly expectedVersion: number) {
    super(`Crop session ${sessionId} is no longer at version ${expectedVersion}.`);
  }
}
