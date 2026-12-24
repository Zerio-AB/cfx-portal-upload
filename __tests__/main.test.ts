/* eslint-disable @typescript-eslint/unbound-method */
import { jest, describe, it, expect, beforeEach } from '@jest/globals'
import {
  axiosMock,
  registerAxiosMock,
  registerCoreMock,
  resetPackageMocks
} from './helpers/mocks.js'

const utilsMock = {
  deleteIfExists: jest.fn(),
  resolveAssetId: jest.fn(),
  getEnv: jest.fn(),
  getUrl: jest.fn(),
  preparePuppeteer: jest.fn(),
  zipAsset: jest.fn(),
  isBetaAsset: jest.fn(),
  getFxManifestVersion: jest.fn(),
  getChangelog: jest.fn(),
  getAssetVersions: jest.fn(),
  deleteAssetVersion: jest.fn(),
  versionsToPrune: jest.fn()
}

const fsMock = {
  statSync: jest.fn(),
  createReadStream: jest.fn()
}

function mockEmptyUpload(): void {
  fsMock.statSync.mockReturnValue({ size: 0 })
  fsMock.createReadStream.mockImplementation((path, range) => ({
    path,
    range
  }))
}

/** The portal's answers to re-upload, upload and finalize, in that order. */
function mockPortalUpload(
  parts: { start: number; end: number }[] = [],
  etags: (string | undefined)[] = parts.map((_, i) => `"etag-${i + 1}"`)
): void {
  ;(axiosMock.post as jest.Mock).mockImplementation(async (url: unknown) => {
    await Promise.resolve()
    if (String(url).endsWith('BEGIN_UPLOAD')) {
      return {
        data: {
          parts: parts.map((p, i) => ({
            part_number: i + 1,
            url: `https://storage.example/part-${i + 1}?X-Amz-Signature=secret`,
            byte_range_start: p.start,
            byte_range_end: p.end
          }))
        }
      }
    }
    return { data: { asset_id: 123, version_id: 456, errors: null } }
  })
  for (const etag of etags) {
    ;(axiosMock.put as jest.Mock).mockResolvedValueOnce({
      headers: etag === undefined ? {} : { etag }
    })
  }
}

/** The URL types main posted to, in order. */
function postedTo(): string[] {
  return (axiosMock.post as jest.Mock).mock.calls.map(c =>
    String(c[0]).replace('https://api/', '')
  )
}

registerCoreMock()
registerAxiosMock()
jest.unstable_mockModule('../src/utils.js', () => utilsMock)
jest.unstable_mockModule('fs', () => {
  const actualFs = jest.requireActual<typeof import('fs')>('fs')
  return {
    ...actualFs,
    statSync: fsMock.statSync,
    createReadStream: fsMock.createReadStream
  }
})

const core = await import('@actions/core')
const main = await import('../src/main.js')
const puppeteer = (await import('puppeteer')).default
const utils = await import('../src/utils.js')
const axios = (await import('axios')).default
const fs = await import('fs')

describe('main', () => {
  let browserMock: {
    newPage: jest.Mock
    close: jest.Mock
    setCookie: jest.Mock
    cookies: jest.Mock
  }
  let pageMock: {
    goto: jest.Mock
    evaluate: jest.Mock
    url: jest.Mock
    close: jest.Mock
  }

  beforeEach(() => {
    resetPackageMocks()
    Object.values(utilsMock).forEach(mock => mock.mockReset())
    Object.values(fsMock).forEach(mock => mock.mockReset())
    mockEmptyUpload()

    pageMock = {
      goto: jest.fn(),
      evaluate: jest.fn(),
      url: jest.fn().mockReturnValue('https://portal.cfx.re'),
      close: jest.fn()
    }

    browserMock = {
      newPage: jest.fn().mockResolvedValue(pageMock),
      close: jest.fn(),
      setCookie: jest.fn(),
      cookies: jest
        .fn()
        .mockResolvedValue([{ name: '_t', value: 'test-cookie' }])
    }
    ;(puppeteer.launch as jest.Mock).mockResolvedValue(browserMock)
    ;(utils.preparePuppeteer as jest.Mock).mockResolvedValue('/chrome')
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'maxRetries':
          return '3'
        case 'makeZip':
          return 'false'
        case 'skipUpload':
          return 'false'
        case 'deleteOlderVersions':
          return 'false'
        case 'beta':
          return 'false'
        default:
          return ''
      }
    })
    ;(utils.getUrl as jest.Mock).mockImplementation((type: string) => {
      if (type === 'SSO') return 'https://sso-url'
      return `https://api/${type}`
    })
  })

  it('should ignore chunkSize, which the portal now decides', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'chunkSize':
          return 'invalid'
        case 'assetId':
          return '123'
        case 'zipPath':
          return 'test.zip'
        case 'maxRetries':
          return '1'
        default:
          return ''
      }
    })
    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
    mockPortalUpload([{ start: 0, end: 10 }])

    await main.run()

    expect(core.setFailed).not.toHaveBeenCalled()
    expect(core.info).toHaveBeenCalledWith('Upload completed.')
  })

  it('should fail if maxRetries is not a number', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      if (name === 'maxRetries') return 'invalid'
      return ''
    })

    await main.run()

    expect(core.setFailed).toHaveBeenCalledWith(
      'Invalid max retries. Must be a number.'
    )
  })

  it('should set beta to true if beta input is true', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'assetId':
          return '123'
        case 'zipPath':
          return 'test.zip'
        case 'beta':
          return 'true'
        case 'maxRetries':
          return '1'
        default:
          return ''
      }
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
    ;(utils.getChangelog as jest.Mock).mockReturnValue('test changelog')
    ;(fs.statSync as jest.Mock).mockReturnValue({ size: 0 })
    ;(axios.post as jest.Mock).mockResolvedValue({
      data: { asset_id: 123, version_id: 456, errors: null, parts: [] }
    })

    await main.run()

    expect(axios.post as jest.Mock).toHaveBeenCalledWith(
      expect.stringContaining('REUPLOAD'),
      expect.objectContaining({ release_candidate: true }),
      expect.anything()
    )
  })

  it('should successfully complete the upload flow', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'assetId':
          return '123'
        case 'zipPath':
          return 'test.zip'
        case 'cookie':
          return 'test-cookie'
        case 'maxRetries':
          return '1'
        default:
          return 'false'
      }
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
    ;(utils.getChangelog as jest.Mock).mockReturnValue('test changelog')
    ;(axios.post as jest.Mock).mockResolvedValue({
      data: {
        asset_id: 123,
        version_id: 456,
        errors: null,
        parts: []
      }
    })
    ;(fs.statSync as jest.Mock).mockReturnValue({ size: 2048 })
    ;(fs.createReadStream as jest.Mock).mockReturnValue({
      [Symbol.asyncIterator]: async function* () {
        await Promise.resolve()
        yield Buffer.from('chunk1')
        yield Buffer.from('chunk2')
      }
    })

    await main.run()

    expect(utils.preparePuppeteer).toHaveBeenCalled()
    expect(puppeteer.launch as jest.Mock).toHaveBeenCalledWith(
      expect.objectContaining({
        executablePath: '/chrome'
      })
    )
    expect(pageMock.goto).toHaveBeenCalledWith(
      'https://sso-url',
      expect.anything()
    )
    expect(core.info).toHaveBeenCalledWith(
      'Redirected to CFX Portal. Uploading file ...'
    )
    expect(browserMock.close).toHaveBeenCalled()
  })

  it('should resolve assetId from assetName if assetId is not provided', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'assetName':
          return 'my-asset'
        case 'zipPath':
          return 'test.zip'
        case 'cookie':
          return 'test-cookie'
        case 'maxRetries':
          return '1'
        default:
          return ''
      }
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')
    ;(utils.resolveAssetId as jest.Mock).mockResolvedValue('789')
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
    ;(utils.getChangelog as jest.Mock).mockReturnValue('test changelog')
    ;(axios.post as jest.Mock).mockResolvedValue({
      data: {
        asset_id: 789,
        version_id: 101,
        errors: null,
        parts: []
      }
    })

    await main.run()

    expect(utils.resolveAssetId as jest.Mock).toHaveBeenCalledWith(
      'my-asset',
      expect.anything()
    )
    expect(core.info).toHaveBeenCalledWith(
      'Redirected to CFX Portal. Uploading file ...'
    )
  })

  it('should use provided zipPath and not call zipAsset', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'assetId':
          return '123'
        case 'zipPath':
          return 'provided.zip'
        case 'maxRetries':
          return '1'
        default:
          return ''
      }
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
    ;(axios.post as jest.Mock).mockResolvedValue({
      data: { asset_id: 123, version_id: 456, errors: null, parts: [] }
    })

    await main.run()

    expect(utils.zipAsset).not.toHaveBeenCalled()
    expect(core.info).toHaveBeenCalledWith(
      'Redirected to CFX Portal. Uploading file ...'
    )
  })

  it('should delete older versions if deleteOlderVersions is true', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'assetId':
          return '123'
        case 'zipPath':
          return 'test.zip'
        case 'cookie':
          return 'test-cookie'
        case 'maxRetries':
          return '1'
        case 'deleteOlderVersions':
          return 'true'
        case 'makeZip':
        case 'skipUpload':
        case 'beta':
          return 'false'
        default:
          return ''
      }
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
    ;(utils.getChangelog as jest.Mock).mockReturnValue('test changelog')
    ;(axios.post as jest.Mock).mockResolvedValue({
      data: {
        asset_id: 123,
        version_id: 456,
        errors: null,
        parts: []
      }
    })
    ;(utils.getAssetVersions as jest.Mock).mockResolvedValue([
      { id: 456, version: '1.0.0', state: 'active' },
      { id: 111, version: '0.9.0' }
    ])

    await main.run()

    expect(core.info).toHaveBeenCalledWith('Deleting older versions ...')
    expect(utils.deleteAssetVersion).toHaveBeenCalledWith(
      '123',
      111,
      expect.anything()
    )
    expect(utils.deleteAssetVersion).not.toHaveBeenCalledWith(
      '123',
      456,
      expect.anything()
    )
  })

  it('should wait for the uploaded version to become active before deleting older versions', async () => {
    jest.useFakeTimers()

    try {
      ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
        switch (name) {
          case 'assetId':
            return '123'
          case 'zipPath':
            return 'test.zip'
          case 'cookie':
            return 'test-cookie'
          case 'maxRetries':
            return '1'
          case 'deleteOlderVersions':
            return 'true'
          case 'makeZip':
          case 'skipUpload':
          case 'beta':
            return 'false'
          default:
            return ''
        }
      })

      pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
      pageMock.url.mockReturnValue('https://portal.cfx.re')
      ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
      ;(utils.getChangelog as jest.Mock).mockReturnValue('test changelog')
      ;(axios.post as jest.Mock).mockResolvedValue({
        data: {
          asset_id: 123,
          version_id: 456,
          errors: null,
          parts: []
        }
      })
      ;(utils.getAssetVersions as jest.Mock)
        .mockResolvedValueOnce([
          { id: 456, version: '1.0.0', state: 'processing' },
          { id: 111, version: '0.9.0', state: 'active' }
        ])
        .mockResolvedValueOnce([
          { id: 456, version: '1.0.0', state: 'active' },
          { id: 111, version: '0.9.0', state: 'active' }
        ])

      const runPromise = main.run()
      await jest.runAllTimersAsync()
      await runPromise

      expect(utils.getAssetVersions).toHaveBeenCalledTimes(2)
      expect(utils.deleteAssetVersion).toHaveBeenCalledWith(
        '123',
        111,
        expect.anything()
      )
      expect(utils.deleteAssetVersion).not.toHaveBeenCalledWith(
        '123',
        456,
        expect.anything()
      )
    } finally {
      jest.useRealTimers()
    }
  })

  it('should fail after timing out while waiting for the uploaded version to become active', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      switch (name) {
        case 'assetId':
          return '123'
        case 'zipPath':
          return 'test.zip'
        case 'cookie':
          return 'test-cookie'
        case 'maxRetries':
          return '1'
        case 'deleteOlderVersions':
          return 'true'
        case 'makeZip':
        case 'skipUpload':
        case 'beta':
          return 'false'
        default:
          return ''
      }
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')
    ;(utils.getChangelog as jest.Mock).mockReturnValue('test changelog')
    ;(axios.post as jest.Mock).mockResolvedValue({
      data: {
        asset_id: 123,
        version_id: 456,
        errors: null,
        parts: []
      }
    })
    ;(utils.getAssetVersions as jest.Mock).mockResolvedValue([
      { id: 456, version: '1.0.0', state: 'processing' },
      { id: 111, version: '0.9.0', state: 'active' }
    ])

    const dateNow = jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(60000)

    try {
      await main.run()

      expect(core.setFailed).toHaveBeenCalledWith(
        'Timed out waiting for version 456 to become active (last state: processing)'
      )
      expect(utils.deleteAssetVersion).not.toHaveBeenCalled()
    } finally {
      dateNow.mockRestore()
    }
  })

  it('should skip upload if skipUpload is true', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      if (name === 'skipUpload') return 'true'
      if (name === 'maxRetries') return '1'
      return ''
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')

    await main.run()

    expect(core.info).toHaveBeenCalledWith('Redirected to CFX Portal.')
    expect(core.info).toHaveBeenCalledWith('Skipping upload...')
    expect(axios.post).not.toHaveBeenCalled()
  })

  it('should handle axios errors gracefully', async () => {
    ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
      if (name === 'maxRetries') return '1'
      if (name === 'assetId') return '123'
      if (name === 'zipPath') return 'test.zip'
      return ''
    })

    pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
    pageMock.url.mockReturnValue('https://portal.cfx.re')

    const mockError = new Error('API Error')
    const axiosError = mockError as unknown as {
      response: { status: number; data: { message: string } }
    }
    axiosError.response = {
      status: 500,
      data: { message: 'Internal Server Error' }
    }
    ;(axios.isAxiosError as unknown as jest.Mock).mockReturnValue(true)
    ;(axios.post as jest.Mock).mockRejectedValueOnce(axiosError)
    ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('1.0.0')

    await main.run()

    expect(core.error).toHaveBeenCalledWith(
      expect.stringContaining('API Request failed [500]')
    )
  })

  describe('maxVersions', () => {
    beforeEach(() => {
      ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
        switch (name) {
          case 'assetId':
            return '123'
          case 'zipPath':
            return 'test.zip'
          case 'maxRetries':
            return '1'
          case 'maxVersions':
            return '5'
          case 'keepVersions':
            return '^2\\.'
          case 'beta':
            return 'false'
          default:
            return ''
        }
      })
      pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
      ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('3.0.3')
      ;(utils.getChangelog as jest.Mock).mockReturnValue('test changelog')
      ;(axios.post as jest.Mock).mockResolvedValue({
        data: { asset_id: 123, version_id: 456, errors: null, parts: [] }
      })
    })

    it('should delete the picked versions before uploading', async () => {
      const versions = [
        { id: 1, version: '' },
        { id: 2, version: '2.0.12' }
      ]
      ;(utils.getAssetVersions as jest.Mock).mockResolvedValue(versions)
      ;(utils.versionsToPrune as jest.Mock).mockReturnValue([versions[0]])

      await main.run()

      expect(core.setFailed).not.toHaveBeenCalled()
      expect(utils.versionsToPrune).toHaveBeenCalledWith(versions, 5, '^2\\.')
      expect(utils.deleteAssetVersion).toHaveBeenCalledTimes(1)
      expect(utils.deleteAssetVersion).toHaveBeenCalledWith(
        '123',
        1,
        expect.anything()
      )
      const deleted = (utils.deleteAssetVersion as jest.Mock).mock
        .invocationCallOrder[0]
      const uploaded = (axios.post as jest.Mock).mock.invocationCallOrder[0]
      expect(deleted).toBeLessThan(uploaded)
    })

    it('should delete nothing when the version is already on the asset', async () => {
      ;(utils.getAssetVersions as jest.Mock).mockResolvedValue([
        { id: 9, version: '3.0.3', state: 'active' }
      ])

      await main.run()

      expect(core.setFailed).toHaveBeenCalledWith(
        'Version 3.0.3 is already on the asset.'
      )
      expect(utils.deleteAssetVersion).not.toHaveBeenCalled()
      expect(axios.post).not.toHaveBeenCalled()
    })

    it('should skip without failing when ifVersionExists is skip', async () => {
      const inputs = (core.getInput as jest.Mock).getMockImplementation()!
      ;(core.getInput as jest.Mock).mockImplementation((name: string) =>
        name === 'ifVersionExists' ? 'skip' : inputs(name)
      )
      ;(utils.getAssetVersions as jest.Mock).mockResolvedValue([
        { id: 9, version: '3.0.3', state: 'active' }
      ])

      await main.run()

      expect(core.setFailed).not.toHaveBeenCalled()
      expect(core.info).toHaveBeenCalledWith(
        'Version 3.0.3 is already on the asset, skipping.'
      )
      expect(utils.deleteAssetVersion).not.toHaveBeenCalled()
      expect(axios.post).not.toHaveBeenCalled()
    })

    describe('when a failed upload left the version unfinished', () => {
      // What run 47427073570 of zerio-multijobs left on its assets: a 3.0.0
      // version still in 'created', without a file.
      const leftover = { id: 9, version: '3.0.3', state: 'created' }
      const older = { id: 2, version: '2.0.12', state: 'active' }

      let inputs: (name: string) => unknown

      beforeEach(() => {
        inputs = (core.getInput as jest.Mock).getMockImplementation() as (
          name: string
        ) => unknown
        ;(core.getInput as jest.Mock).mockImplementation((name: string) =>
          name === 'ifVersionExists' ? 'skip' : inputs(name)
        )
        ;(utils.getAssetVersions as jest.Mock).mockResolvedValue([
          older,
          leftover
        ])
        ;(utils.versionsToPrune as jest.Mock).mockReturnValue([])
        mockPortalUpload([{ start: 0, end: 10 }])
      })

      it('should not skip, but delete it and upload again', async () => {
        await main.run()

        expect(core.setFailed).not.toHaveBeenCalled()
        expect(core.info).not.toHaveBeenCalledWith(
          'Version 3.0.3 is already on the asset, skipping.'
        )
        expect(utils.deleteAssetVersion).toHaveBeenCalledTimes(1)
        expect(utils.deleteAssetVersion).toHaveBeenCalledWith(
          '123',
          9,
          expect.anything()
        )
        expect(postedTo()).toEqual([
          'REUPLOAD',
          'BEGIN_UPLOAD',
          'FINALIZE_UPLOAD'
        ])
        const deleted = (utils.deleteAssetVersion as jest.Mock).mock
          .invocationCallOrder[0]
        const uploaded = (axios.post as jest.Mock).mock.invocationCallOrder[0]
        expect(deleted).toBeLessThan(uploaded)
      })

      it('should say why it deletes the version', async () => {
        await main.run()

        expect(core.info).toHaveBeenCalledWith(
          'Version 3.0.3 is on the asset but created ' +
            '(an earlier upload did not finish): deleting it and uploading again ...'
        )
      })

      it('should not count it when making room', async () => {
        await main.run()

        expect(utils.versionsToPrune).toHaveBeenCalledWith([older], 5, '^2\\.')
      })

      it('should clear other unfinished versions before working ones', async () => {
        ;(utils.getAssetVersions as jest.Mock).mockResolvedValue([
          leftover,
          { id: 8, version: '3.0.2', state: 'created' },
          older
        ])

        await main.run()

        const deleted = (utils.deleteAssetVersion as jest.Mock).mock.calls.map(
          call => call[1]
        )
        expect(deleted).toEqual([9, 8])
        expect(utils.versionsToPrune).toHaveBeenCalledWith([older], 5, '^2\\.')
        expect(postedTo()).toContain('FINALIZE_UPLOAD')
      })

      it('should replace it with ifVersionExists fail too', async () => {
        ;(core.getInput as jest.Mock).mockImplementation((name: string) =>
          name === 'ifVersionExists' ? 'fail' : inputs(name)
        )

        await main.run()

        expect(core.setFailed).not.toHaveBeenCalled()
        expect(utils.deleteAssetVersion).toHaveBeenCalledWith(
          '123',
          9,
          expect.anything()
        )
        expect(postedTo()).toContain('FINALIZE_UPLOAD')
      })

      it('should still skip when the version is also there active', async () => {
        ;(utils.getAssetVersions as jest.Mock).mockResolvedValue([
          leftover,
          { id: 10, version: '3.0.3', state: 'active' }
        ])

        await main.run()

        expect(core.setFailed).not.toHaveBeenCalled()
        expect(core.info).toHaveBeenCalledWith(
          'Version 3.0.3 is already on the asset, skipping.'
        )
        expect(utils.deleteAssetVersion).not.toHaveBeenCalled()
        expect(axios.post).not.toHaveBeenCalled()
      })
    })
  })

  describe('upload', () => {
    beforeEach(() => {
      ;(core.getInput as jest.Mock).mockImplementation((name: string) => {
        switch (name) {
          case 'assetId':
            return '123'
          case 'zipPath':
            return 'dist/test.zip'
          case 'maxRetries':
            return '1'
          case 'beta':
            return 'false'
          default:
            return ''
        }
      })
      pageMock.evaluate.mockResolvedValueOnce({ url: 'https://forum-redirect' })
      ;(utils.getFxManifestVersion as jest.Mock).mockReturnValue('3.0.0')
      ;(utils.getChangelog as jest.Mock).mockReturnValue('changelog')
      fsMock.statSync.mockReturnValue({ size: 25 })
    })

    it('should use the endpoints of the portal upload form, not upload-chunk', async () => {
      mockPortalUpload([{ start: 0, end: 25 }])

      await main.run()

      expect(core.setFailed).not.toHaveBeenCalled()
      expect(postedTo()).toEqual([
        'REUPLOAD',
        'BEGIN_UPLOAD',
        'FINALIZE_UPLOAD'
      ])
      const urlTypes = (utils.getUrl as jest.Mock).mock.calls.map(c => c[0])
      expect(urlTypes).not.toContain('UPLOAD_CHUNK')
      expect(urlTypes).not.toContain('COMPLETE_UPLOAD')
    })

    it('should create the version without chunk fields', async () => {
      mockPortalUpload([{ start: 0, end: 25 }])

      await main.run()

      expect(axios.post).toHaveBeenNthCalledWith(
        1,
        'https://api/REUPLOAD',
        {
          name: 'test.zip',
          original_file_name: 'test.zip',
          release_candidate: false,
          version: '3.0.0',
          changelog: 'changelog'
        },
        { headers: { Cookie: '_t=test-cookie' } }
      )
      expect(utils.getUrl).toHaveBeenCalledWith('REUPLOAD', { id: '123' })
    })

    it('should ask for the parts with the file size', async () => {
      mockPortalUpload([{ start: 0, end: 25 }])

      await main.run()

      expect(axios.post).toHaveBeenNthCalledWith(
        2,
        'https://api/BEGIN_UPLOAD',
        { size: 25 },
        { headers: { Cookie: '_t=test-cookie' } }
      )
      expect(utils.getUrl).toHaveBeenCalledWith('BEGIN_UPLOAD', {
        id: 123,
        version_id: 456
      })
    })

    it('should PUT each byte range to its presigned URL, without cookies', async () => {
      mockPortalUpload([
        { start: 0, end: 10 },
        { start: 10, end: 25 }
      ])

      await main.run()

      expect(axios.put).toHaveBeenCalledTimes(2)
      expect(axios.put).toHaveBeenNthCalledWith(
        1,
        'https://storage.example/part-1?X-Amz-Signature=secret',
        { path: 'dist/test.zip', range: { start: 0, end: 9 } },
        expect.objectContaining({
          headers: { 'Content-Length': 10, 'Content-Type': false }
        })
      )
      expect(axios.put).toHaveBeenNthCalledWith(
        2,
        'https://storage.example/part-2?X-Amz-Signature=secret',
        { path: 'dist/test.zip', range: { start: 10, end: 24 } },
        expect.objectContaining({
          headers: { 'Content-Length': 15, 'Content-Type': false }
        })
      )
      expect(core.info).toHaveBeenCalledWith('Uploaded part 2/2')
    })

    it('should finalize with every part and its ETag', async () => {
      mockPortalUpload(
        [
          { start: 0, end: 10 },
          { start: 10, end: 25 }
        ],
        ['"a"', '"b"']
      )

      await main.run()

      expect(axios.post).toHaveBeenNthCalledWith(
        3,
        'https://api/FINALIZE_UPLOAD',
        {
          uploaded_parts: [
            { part_number: 1, etag: '"a"' },
            { part_number: 2, etag: '"b"' }
          ]
        },
        { headers: { Cookie: '_t=test-cookie' } }
      )
      expect(core.info).toHaveBeenCalledWith('Upload completed.')
    })

    it('should not finalize when a part returns no ETag', async () => {
      mockPortalUpload(
        [
          { start: 0, end: 10 },
          { start: 10, end: 25 }
        ],
        [undefined]
      )

      await main.run()

      expect(core.setFailed).toHaveBeenCalledWith(
        'Failed to upload part 1: no ETag returned.'
      )
      expect(axios.put).toHaveBeenCalledTimes(1)
      expect(postedTo()).not.toContain('FINALIZE_UPLOAD')
    })

    it('should fail when the portal returns no parts', async () => {
      ;(axios.post as jest.Mock)
        .mockResolvedValueOnce({ data: { asset_id: 123, version_id: 456 } })
        .mockResolvedValueOnce({ data: {} })

      await main.run()

      expect(core.setFailed).toHaveBeenCalledWith(
        'The portal returned no upload parts. See debug logs for more information.'
      )
      expect(postedTo()).not.toContain('FINALIZE_UPLOAD')
    })

    it('should name the failed request, without its query string', async () => {
      mockPortalUpload([{ start: 0, end: 25 }])
      const error = Object.assign(
        new Error('Request failed with status code 404'),
        {
          config: {
            method: 'put',
            url: 'https://storage.example/part-1?X-Amz-Signature=secret'
          },
          response: { status: 404, data: '404 page not found' }
        }
      )
      ;(axios.isAxiosError as unknown as jest.Mock).mockReturnValue(true)
      ;(axios.put as jest.Mock).mockReset()
      ;(axios.put as jest.Mock).mockRejectedValueOnce(error)

      await main.run()

      expect(core.error).toHaveBeenCalledWith(
        'Request: PUT https://storage.example/part-1'
      )
      expect(core.setFailed).toHaveBeenCalledWith(
        'Request failed with status code 404'
      )
    })
  })
})
