pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract RSVPFhe is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;
    uint256 public currentBatchId;
    mapping(uint256 => bool) public isBatchClosed;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    struct Invitation {
        euint32 encryptedEventId;
        euint32 encryptedMaxCapacity;
        euint32 encryptedDepositAmount;
    }
    mapping(uint256 => mapping(address => Invitation)) public batchInvitations;

    struct RSVP {
        euint32 encryptedEventId;
        euint32 encryptedAttendeeId;
        ebool encryptedIsAttending;
        euint32 encryptedDepositAmount;
    }
    mapping(uint256 => mapping(address => RSVP)) public batchRSVPs;

    struct AggregatedBatchData {
        euint32 totalAttending;
        euint32 totalDepositHeld;
    }
    mapping(uint256 => AggregatedBatchData) public batchAggregations;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event Paused(address account);
    event Unpaused(address account);
    event CooldownSecondsSet(uint256 oldCooldown, uint256 newCooldown);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event InvitationSubmitted(address indexed provider, uint256 indexed batchId, euint32 encryptedEventId);
    event RSVPSubmitted(address indexed provider, uint256 indexed batchId, euint32 encryptedEventId);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event BatchProcessed(uint256 indexed batchId, uint256 totalAttending, uint256 totalDepositHeld);

    error NotOwner();
    error NotProvider();
    error PausedState();
    error CooldownActive();
    error BatchClosedOrInvalid();
    error BatchNotClosed();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidDecryption();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert PausedState();
        _;
    }

    modifier submissionRateLimited() {
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastSubmissionTime[msg.sender] = block.timestamp;
        _;
    }

    modifier decryptionRequestRateLimited() {
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        _;
    }

    constructor() {
        owner = msg.sender;
        isProvider[owner] = true;
        emit ProviderAdded(owner);
        currentBatchId = 1; // Start with batch 1
        cooldownSeconds = 30; // Default cooldown
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        if (!isProvider[provider]) {
            isProvider[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) external onlyOwner {
        if (isProvider[provider]) {
            isProvider[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function pause() external onlyOwner whenNotPaused {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) external onlyOwner {
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = newCooldownSeconds;
        emit CooldownSecondsSet(oldCooldown, newCooldownSeconds);
    }

    function openNewBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        // New batch is open by default, no explicit storage for open state needed
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 batchId) external onlyOwner whenNotPaused {
        if (batchId == 0 || batchId > currentBatchId || isBatchClosed[batchId]) {
            revert BatchClosedOrInvalid();
        }
        isBatchClosed[batchId] = true;
        emit BatchClosed(batchId);
    }

    function submitInvitation(
        uint256 batchId,
        euint32 encryptedEventId,
        euint32 encryptedMaxCapacity,
        euint32 encryptedDepositAmount
    ) external onlyProvider whenNotPaused submissionRateLimited {
        if (batchId == 0 || batchId > currentBatchId || isBatchClosed[batchId]) {
            revert BatchClosedOrInvalid();
        }
        batchInvitations[batchId][msg.sender] = Invitation({
            encryptedEventId: encryptedEventId,
            encryptedMaxCapacity: encryptedMaxCapacity,
            encryptedDepositAmount: encryptedDepositAmount
        });
        emit InvitationSubmitted(msg.sender, batchId, encryptedEventId);
    }

    function submitRSVP(
        uint256 batchId,
        euint32 encryptedEventId,
        euint32 encryptedAttendeeId,
        ebool encryptedIsAttending,
        euint32 encryptedDepositAmount
    ) external onlyProvider whenNotPaused submissionRateLimited {
        if (batchId == 0 || batchId > currentBatchId || isBatchClosed[batchId]) {
            revert BatchClosedOrInvalid();
        }
        batchRSVPs[batchId][msg.sender] = RSVP({
            encryptedEventId: encryptedEventId,
            encryptedAttendeeId: encryptedAttendeeId,
            encryptedIsAttending: encryptedIsAttending,
            encryptedDepositAmount: encryptedDepositAmount
        });
        emit RSVPSubmitted(msg.sender, batchId, encryptedEventId);
    }

    function requestBatchProcessing(uint256 batchId) external onlyOwner whenNotPaused decryptionRequestRateLimited {
        if (batchId == 0 || batchId > currentBatchId || !isBatchClosed[batchId]) {
            revert BatchNotClosed();
        }

        // Initialize aggregators if not already done (e.g. if this is a retry)
        _initIfNeeded(batchAggregations[batchId].totalAttending);
        _initIfNeeded(batchAggregations[batchId].totalDepositHeld);

        // Prepare ciphertexts for decryption
        bytes32[] memory cts = new bytes32[](2);
        cts[0] = FHE.toBytes32(batchAggregations[batchId].totalAttending);
        cts[1] = FHE.toBytes32(batchAggregations[batchId].totalDepositHeld);

        bytes32 stateHash = _hashCiphertexts(cts);

        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext({ batchId: batchId, stateHash: stateHash, processed: false });
        emit DecryptionRequested(requestId, batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();

        DecryptionContext memory ctx = decryptionContexts[requestId];
        bytes32 currentHash = _recomputeStateHash(ctx.batchId);
        if (currentHash != ctx.stateHash) revert StateMismatch();

        if (!FHE.checkSignatures(requestId, cleartexts, proof)) revert InvalidDecryption();

        (uint32 totalAttendingCleartext, uint32 totalDepositHeldCleartext) = abi.decode(cleartexts, (uint32, uint32));

        decryptionContexts[requestId].processed = true; // Mark as processed

        emit BatchProcessed(ctx.batchId, totalAttendingCleartext, totalDepositHeldCleartext);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _recomputeStateHash(uint256 batchId) internal view returns (bytes32) {
        // Rebuild cts array in the exact same order as in requestBatchProcessing
        bytes32[] memory cts = new bytes32[](2);
        cts[0] = FHE.toBytes32(batchAggregations[batchId].totalAttending);
        cts[1] = FHE.toBytes32(batchAggregations[batchId].totalDepositHeld);
        return _hashCiphertexts(cts);
    }

    function _initIfNeeded(euint32 s) internal {
        if (!FHE.isInitialized(s)) FHE.asEuint32(0);
    }

    function _initIfNeeded(ebool b) internal {
        if (!FHE.isInitialized(b)) FHE.asEbool(false);
    }
}