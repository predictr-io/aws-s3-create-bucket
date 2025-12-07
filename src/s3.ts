import {
  S3Client,
  CreateBucketCommand,
  CreateBucketCommandInput,
  HeadBucketCommand,
  PutBucketVersioningCommand,
  PutBucketEncryptionCommand,
  PutPublicAccessBlockCommand,
  PutBucketTaggingCommand,
  BucketAlreadyExists,
  BucketAlreadyOwnedByYou,
  BucketLocationConstraint
} from '@aws-sdk/client-s3';
import * as core from '@actions/core';

export interface BucketConfig {
  bucketName: string;
  region: string;
  skipIfExists: boolean;
  versioning: 'Enabled' | 'Suspended';
  encryption: 'AES256' | 'aws:kms';
  kmsKeyId?: string;
  blockPublicAccess: boolean;
  objectLockEnabled: boolean;
  tags?: string; // JSON string
}

export interface BucketResult {
  success: boolean;
  bucketName?: string;
  bucketArn?: string;
  created?: boolean;
  error?: string;
}

/**
 * Parse tags from JSON string
 */
export function parseTags(tagsJson: string): Record<string, string> {
  try {
    const parsed = JSON.parse(tagsJson);
    const tags: Record<string, string> = {};

    for (const [key, value] of Object.entries(parsed)) {
      tags[key] = String(value);
    }

    return tags;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse tags: ${errorMessage}`);
  }
}

/**
 * Validate bucket name according to S3 naming rules
 */
export function validateBucketName(bucketName: string): void {
  // Bucket name must not be empty
  if (!bucketName || bucketName.trim().length === 0) {
    throw new Error('Bucket name cannot be empty');
  }

  // Length: 3-63 characters
  if (bucketName.length < 3 || bucketName.length > 63) {
    throw new Error(`Bucket name must be between 3 and 63 characters (got ${bucketName.length})`);
  }

  // Must start and end with lowercase letter or number
  if (!/^[a-z0-9]/.test(bucketName) || !/[a-z0-9]$/.test(bucketName)) {
    throw new Error(
      `Bucket name "${bucketName}" must start and end with a lowercase letter or number`
    );
  }

  // Valid characters: lowercase letters, numbers, dots, hyphens
  const validPattern = /^[a-z0-9.-]+$/;
  if (!validPattern.test(bucketName)) {
    throw new Error(
      `Bucket name "${bucketName}" contains invalid characters. Only lowercase letters, numbers, dots, and hyphens are allowed.`
    );
  }

  // Must not be formatted as an IP address
  if (/^\d+\.\d+\.\d+\.\d+$/.test(bucketName)) {
    throw new Error(`Bucket name "${bucketName}" must not be formatted as an IP address`);
  }

  // Must not contain consecutive periods
  if (bucketName.includes('..')) {
    throw new Error(`Bucket name "${bucketName}" must not contain consecutive periods`);
  }

  // Must not contain 'xn--' prefix (reserved for transfer acceleration)
  if (bucketName.startsWith('xn--')) {
    throw new Error(`Bucket name "${bucketName}" must not start with 'xn--' prefix`);
  }

  // Must not end with '-s3alias' suffix
  if (bucketName.endsWith('-s3alias')) {
    throw new Error(`Bucket name "${bucketName}" must not end with '-s3alias' suffix`);
  }
}

/**
 * Validate encryption configuration
 */
export function validateEncryption(encryption: string, kmsKeyId?: string): void {
  if (encryption !== 'AES256' && encryption !== 'aws:kms') {
    throw new Error(`Invalid encryption type: "${encryption}". Must be "AES256" or "aws:kms".`);
  }

  if (encryption === 'aws:kms' && !kmsKeyId) {
    throw new Error('kms-key-id is required when encryption is set to "aws:kms"');
  }

  if (encryption === 'AES256' && kmsKeyId) {
    core.warning('kms-key-id is specified but encryption is set to "AES256". The KMS key ID will be ignored.');
  }
}

/**
 * Validate versioning configuration
 */
export function validateVersioning(versioning: string): void {
  if (versioning !== 'Enabled' && versioning !== 'Suspended') {
    throw new Error(`Invalid versioning value: "${versioning}". Must be "Enabled" or "Suspended".`);
  }
}

/**
 * Check if bucket already exists
 */
export async function checkBucketExists(
  client: S3Client,
  bucketName: string
): Promise<boolean> {
  try {
    const command = new HeadBucketCommand({ Bucket: bucketName });
    await client.send(command);
    return true;
  } catch (error) {
    const errorName = (error as Error & { name?: string }).name;
    if (errorName === 'NotFound' || errorName === 'NoSuchBucket') {
      return false;
    }
    // Re-throw other errors (like permission errors)
    throw error;
  }
}

/**
 * Get bucket ARN from bucket name and region
 */
export function getBucketArn(bucketName: string): string {
  return `arn:aws:s3:::${bucketName}`;
}

/**
 * Create an S3 bucket
 */
export async function createBucket(
  client: S3Client,
  config: BucketConfig
): Promise<BucketResult> {
  try {
    // Validate inputs
    validateBucketName(config.bucketName);
    validateVersioning(config.versioning);
    validateEncryption(config.encryption, config.kmsKeyId);

    core.info(`Bucket name: ${config.bucketName}`);
    core.info(`Region: ${config.region}`);

    // Check if bucket already exists
    const exists = await checkBucketExists(client, config.bucketName);

    if (exists) {
      if (config.skipIfExists) {
        core.info(`✓ Bucket already exists: ${config.bucketName}`);
        core.info('Skip-if-exists is enabled, treating as success');

        const bucketArn = getBucketArn(config.bucketName);

        return {
          success: true,
          bucketName: config.bucketName,
          bucketArn,
          created: false
        };
      } else {
        throw new Error(`Bucket "${config.bucketName}" already exists. Set skip-if-exists=true to succeed when bucket exists.`);
      }
    }

    core.info('Creating new bucket...');

    // Build command input
    const input: CreateBucketCommandInput = {
      Bucket: config.bucketName
    };

    // Add region-specific configuration
    // Note: us-east-1 does not require LocationConstraint
    if (config.region !== 'us-east-1') {
      input.CreateBucketConfiguration = {
        LocationConstraint: config.region as BucketLocationConstraint
      };
    }

    // Add object lock if enabled (must be set at creation time)
    if (config.objectLockEnabled) {
      input.ObjectLockEnabledForBucket = true;
      core.info('Object Lock: Enabled (cannot be changed after creation)');
    }

    // Create bucket
    try {
      const command = new CreateBucketCommand(input);
      await client.send(command);
      core.info('✓ Bucket created successfully');
    } catch (error) {
      const errorName = (error as Error & { name?: string }).name;
      // Handle race condition where bucket was created between our check and create attempt
      if (errorName === 'BucketAlreadyExists' || errorName === 'BucketAlreadyOwnedByYou' ||
          error instanceof BucketAlreadyExists || error instanceof BucketAlreadyOwnedByYou) {
        if (config.skipIfExists) {
          core.info('Bucket was created by another process, skip-if-exists is enabled');
        } else {
          throw new Error(`Bucket "${config.bucketName}" already exists. Set skip-if-exists=true to succeed when bucket exists.`);
        }
      } else {
        throw error;
      }
    }

    // Configure versioning
    if (config.versioning === 'Enabled') {
      core.info('Enabling versioning...');
      const versioningCommand = new PutBucketVersioningCommand({
        Bucket: config.bucketName,
        VersioningConfiguration: {
          Status: 'Enabled'
        }
      });
      await client.send(versioningCommand);
      core.info('✓ Versioning enabled');
    }

    // Configure encryption
    core.info(`Configuring encryption (${config.encryption})...`);
    const encryptionCommand = new PutBucketEncryptionCommand({
      Bucket: config.bucketName,
      ServerSideEncryptionConfiguration: {
        Rules: [
          {
            ApplyServerSideEncryptionByDefault: {
              SSEAlgorithm: config.encryption,
              ...(config.encryption === 'aws:kms' && config.kmsKeyId && {
                KMSMasterKeyID: config.kmsKeyId
              })
            },
            BucketKeyEnabled: config.encryption === 'aws:kms'
          }
        ]
      }
    });
    await client.send(encryptionCommand);
    core.info('✓ Encryption configured');

    // Configure public access block
    if (config.blockPublicAccess) {
      core.info('Configuring public access block...');
      const publicAccessCommand = new PutPublicAccessBlockCommand({
        Bucket: config.bucketName,
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          IgnorePublicAcls: true,
          BlockPublicPolicy: true,
          RestrictPublicBuckets: true
        }
      });
      await client.send(publicAccessCommand);
      core.info('✓ Public access blocked');
    }

    // Add tags if provided
    if (config.tags) {
      const tags = parseTags(config.tags);
      core.info(`Adding ${Object.keys(tags).length} tag(s)...`);

      const taggingCommand = new PutBucketTaggingCommand({
        Bucket: config.bucketName,
        Tagging: {
          TagSet: Object.entries(tags).map(([Key, Value]) => ({ Key, Value }))
        }
      });
      await client.send(taggingCommand);
      core.info('✓ Tags added');
    }

    const bucketArn = getBucketArn(config.bucketName);
    core.info(`Bucket ARN: ${bucketArn}`);

    return {
      success: true,
      bucketName: config.bucketName,
      bucketArn,
      created: true
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    core.error(`Failed to create bucket: ${errorMessage}`);
    return {
      success: false,
      error: errorMessage
    };
  }
}
