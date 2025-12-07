import * as core from '@actions/core';
import { S3Client } from '@aws-sdk/client-s3';
import {
  createBucket,
  BucketConfig
} from './s3';

async function run(): Promise<void> {
  try {
    // Get inputs
    const bucketName = core.getInput('bucket-name', { required: true });
    const region = core.getInput('region') || 'us-east-1';
    const skipIfExistsStr = core.getInput('skip-if-exists') || 'false';
    const versioningStr = core.getInput('versioning') || 'Suspended';
    const encryptionStr = core.getInput('encryption') || 'AES256';
    const kmsKeyId = core.getInput('kms-key-id') || undefined;
    const blockPublicAccessStr = core.getInput('block-public-access') || 'true';
    const objectLockEnabledStr = core.getInput('object-lock-enabled') || 'false';
    const tags = core.getInput('tags') || undefined;

    core.info('AWS S3 Create Bucket');
    core.info(`Bucket Name: ${bucketName}`);

    // Early validation: Check bucket name is not empty
    if (!bucketName || bucketName.trim().length === 0) {
      throw new Error('bucket-name cannot be empty');
    }

    // Validate and parse versioning
    if (versioningStr !== 'Enabled' && versioningStr !== 'Suspended') {
      throw new Error(`Invalid versioning: "${versioningStr}". Must be "Enabled" or "Suspended".`);
    }
    const versioning = versioningStr as 'Enabled' | 'Suspended';

    // Validate and parse encryption
    if (encryptionStr !== 'AES256' && encryptionStr !== 'aws:kms') {
      throw new Error(`Invalid encryption: "${encryptionStr}". Must be "AES256" or "aws:kms".`);
    }
    const encryption = encryptionStr as 'AES256' | 'aws:kms';

    // Parse boolean values
    const skipIfExists = skipIfExistsStr.toLowerCase() === 'true';
    const blockPublicAccess = blockPublicAccessStr.toLowerCase() === 'true';
    const objectLockEnabled = objectLockEnabledStr.toLowerCase() === 'true';

    // Create S3 client (uses AWS credentials from environment)
    const client = new S3Client({ region });

    // Build configuration
    const config: BucketConfig = {
      bucketName,
      region,
      skipIfExists,
      versioning,
      encryption,
      kmsKeyId,
      blockPublicAccess,
      objectLockEnabled,
      tags
    };

    // Create bucket
    const result = await createBucket(client, config);

    // Handle result
    if (!result.success) {
      throw new Error(result.error || 'Failed to create bucket');
    }

    // Set outputs
    if (result.bucketName) {
      core.setOutput('bucket-name', result.bucketName);
    }

    if (result.bucketArn) {
      core.setOutput('bucket-arn', result.bucketArn);
    }

    if (result.created !== undefined) {
      core.setOutput('created', String(result.created));
    }

    // Summary
    core.info('');
    core.info('='.repeat(50));
    if (result.created) {
      core.info('Bucket created successfully');
    } else {
      core.info('Bucket already exists (skip-if-exists enabled)');
    }
    if (result.bucketName) {
      core.info(`Bucket Name: ${result.bucketName}`);
    }
    if (result.bucketArn) {
      core.info(`Bucket ARN: ${result.bucketArn}`);
    }
    core.info('='.repeat(50));

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    core.setFailed(errorMessage);
  }
}

run();
