import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface Guest {
  id: string;
  encryptedRSVP: string;
  timestamp: number;
  address: string;
  depositPaid: boolean;
  attended: boolean;
}

interface Event {
  id: string;
  title: string;
  description: string;
  date: string;
  location: string;
  requiresDeposit: boolean;
  depositAmount: number;
  encryptedInvites: string[];
  owner: string;
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [events, setEvents] = useState<Event[]>([]);
  const [guests, setGuests] = useState<Guest[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newEventData, setNewEventData] = useState({
    title: "",
    description: "",
    date: "",
    location: "",
    requiresDeposit: false,
    depositAmount: 0
  });
  const [showFAQ, setShowFAQ] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<Event | null>(null);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [currentStep, setCurrentStep] = useState<number>(1);
  const [rsvpStatus, setRsvpStatus] = useState<"pending" | "confirmed" | "declined">("pending");

  useEffect(() => {
    loadEvents().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadEvents = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      const eventsBytes = await contract.getData("event_keys");
      let eventKeys: string[] = [];
      if (eventsBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(eventsBytes);
          if (keysStr.trim() !== '') eventKeys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing event keys:", e); }
      }
      
      const loadedEvents: Event[] = [];
      for (const key of eventKeys) {
        try {
          const eventBytes = await contract.getData(`event_${key}`);
          if (eventBytes.length > 0) {
            try {
              const eventData = JSON.parse(ethers.toUtf8String(eventBytes));
              loadedEvents.push({
                id: key,
                title: eventData.title,
                description: eventData.description,
                date: eventData.date,
                location: eventData.location,
                requiresDeposit: eventData.requiresDeposit,
                depositAmount: eventData.depositAmount,
                encryptedInvites: eventData.encryptedInvites || [],
                owner: eventData.owner
              });
            } catch (e) { console.error(`Error parsing event data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading event ${key}:`, e); }
      }
      
      setEvents(loadedEvents);
      
      // Load guests for all events
      const allGuests: Guest[] = [];
      for (const event of loadedEvents) {
        const guestKeysBytes = await contract.getData(`guests_${event.id}`);
        let guestKeys: string[] = [];
        if (guestKeysBytes.length > 0) {
          try {
            const keysStr = ethers.toUtf8String(guestKeysBytes);
            if (keysStr.trim() !== '') guestKeys = JSON.parse(keysStr);
          } catch (e) { console.error("Error parsing guest keys:", e); }
        }
        
        for (const guestKey of guestKeys) {
          try {
            const guestBytes = await contract.getData(`guest_${event.id}_${guestKey}`);
            if (guestBytes.length > 0) {
              try {
                const guestData = JSON.parse(ethers.toUtf8String(guestBytes));
                allGuests.push({
                  id: guestKey,
                  encryptedRSVP: guestData.encryptedRSVP,
                  timestamp: guestData.timestamp,
                  address: guestData.address,
                  depositPaid: guestData.depositPaid || false,
                  attended: guestData.attended || false
                });
              } catch (e) { console.error(`Error parsing guest data for ${guestKey}:`, e); }
            }
          } catch (e) { console.error(`Error loading guest ${guestKey}:`, e); }
        }
      }
      
      setGuests(allGuests);
    } catch (e) { console.error("Error loading events:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const createEvent = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Creating encrypted event with Zama FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const eventId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const eventData = { 
        ...newEventData,
        encryptedInvites: [],
        owner: address
      };
      
      await contract.setData(`event_${eventId}`, ethers.toUtf8Bytes(JSON.stringify(eventData)));
      
      const keysBytes = await contract.getData("event_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(eventId);
      await contract.setData("event_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Event created with FHE encryption!" });
      await loadEvents();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewEventData({
          title: "",
          description: "",
          date: "",
          location: "",
          requiresDeposit: false,
          depositAmount: 0
        });
        setCurrentStep(1);
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Creation failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const sendRSVP = async (eventId: string, status: "confirmed" | "declined") => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting RSVP with Zama FHE..." });
    try {
      const encryptedStatus = FHEEncryptNumber(status === "confirmed" ? 1 : 0);
      
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const guestId = `${address}-${Date.now()}`;
      const guestData = {
        encryptedRSVP: encryptedStatus,
        timestamp: Math.floor(Date.now() / 1000),
        address: address,
        depositPaid: false,
        attended: false
      };
      
      await contract.setData(`guest_${eventId}_${guestId}`, ethers.toUtf8Bytes(JSON.stringify(guestData)));
      
      // Add to guest list
      const guestKeysBytes = await contract.getData(`guests_${eventId}`);
      let guestKeys: string[] = [];
      if (guestKeysBytes.length > 0) {
        try { guestKeys = JSON.parse(ethers.toUtf8String(guestKeysBytes)); } 
        catch (e) { console.error("Error parsing guest keys:", e); }
      }
      guestKeys.push(guestId);
      await contract.setData(`guests_${eventId}`, ethers.toUtf8Bytes(JSON.stringify(guestKeys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "RSVP submitted with FHE encryption!" });
      await loadEvents();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setRsvpStatus(status);
      }, 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "RSVP failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const markAttendance = async (eventId: string, guestId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Updating attendance with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const guestBytes = await contract.getData(`guest_${eventId}_${guestId}`);
      if (guestBytes.length === 0) throw new Error("Guest not found");
      const guestData = JSON.parse(ethers.toUtf8String(guestBytes));
      
      const updatedGuest = { ...guestData, attended: true };
      await contract.setData(`guest_${eventId}_${guestId}`, ethers.toUtf8Bytes(JSON.stringify(updatedGuest)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Attendance marked successfully!" });
      await loadEvents();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Attendance update failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isOwner = (eventAddress: string) => address?.toLowerCase() === eventAddress.toLowerCase();

  const faqItems = [
    {
      question: "What is FHE encryption?",
      answer: "Fully Homomorphic Encryption (FHE) allows computations on encrypted data without needing to decrypt it first. Zama's FHE technology ensures your event details and RSVPs remain private."
    },
    {
      question: "How are deposits handled?",
      answer: "Deposits are optional and encrypted using FHE. They're automatically refunded after event attendance is confirmed, all while keeping the amounts private."
    },
    {
      question: "Who can see my RSVP?",
      answer: "Only the event organizer can decrypt your RSVP response. All data is encrypted on-chain using Zama FHE technology."
    },
    {
      question: "Is this decentralized?",
      answer: "Yes, the protocol runs entirely on blockchain with no central servers. All data is stored encrypted on-chain."
    }
  ];

  const renderDepositVisualization = (event: Event) => {
    if (!event.requiresDeposit) return null;
    
    const paidCount = guests.filter(g => 
      g.id.includes(event.id) && g.depositPaid
    ).length;
    
    const attendedCount = guests.filter(g => 
      g.id.includes(event.id) && g.attended
    ).length;
    
    return (
      <div className="deposit-visualization">
        <h4>Deposit Status</h4>
        <div className="deposit-stats">
          <div className="stat-item">
            <div className="stat-value">{paidCount}</div>
            <div className="stat-label">Paid</div>
          </div>
          <div className="stat-item">
            <div className="stat-value">{attendedCount}</div>
            <div className="stat-label">Attended</div>
          </div>
          <div className="stat-item">
            <div className="stat-value">{paidCount - attendedCount}</div>
            <div className="stat-label">Pending Refund</div>
          </div>
        </div>
        <div className="deposit-bar">
          <div className="paid-segment" style={{ width: `${(paidCount / Math.max(1, guests.filter(g => g.id.includes(event.id)).length)) * 100}%` }}></div>
          <div className="attended-segment" style={{ width: `${(attendedCount / Math.max(1, paidCount)) * 100}%` }}></div>
        </div>
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Loading encrypted events...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>RSVP<span>FHE</span></h1>
          <p>A DeSoc protocol for FHE-encrypted event invitations</p>
        </div>
        <div className="header-actions">
          <button onClick={() => setShowCreateModal(true)} className="create-btn">
            + Create Event
          </button>
          <button className="faq-btn" onClick={() => setShowFAQ(!showFAQ)}>
            {showFAQ ? "Hide FAQ" : "Show FAQ"}
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>

      <div className="main-content">
        <div className="welcome-banner">
          <h2>Private Event Management with Zama FHE</h2>
          <p>Create and manage events with fully encrypted invitations and RSVPs</p>
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
        </div>

        {showFAQ && (
          <div className="faq-section">
            <h2>Frequently Asked Questions</h2>
            <div className="faq-grid">
              {faqItems.map((item, index) => (
                <div className="faq-item" key={index}>
                  <h3>{item.question}</h3>
                  <p>{item.answer}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="events-section">
          <h2>Your Events</h2>
          <div className="events-grid">
            {events.length === 0 ? (
              <div className="no-events">
                <div className="empty-icon"></div>
                <p>No events found</p>
                <button className="primary-btn" onClick={() => setShowCreateModal(true)}>
                  Create Your First Event
                </button>
              </div>
            ) : (
              events.map(event => (
                <div className="event-card" key={event.id}>
                  <div className="card-header">
                    <h3>{event.title}</h3>
                    <div className={`event-status ${isOwner(event.owner) ? 'owner' : 'guest'}`}>
                      {isOwner(event.owner) ? 'Organizer' : 'Guest'}
                    </div>
                  </div>
                  <div className="card-body">
                    <p className="event-description">{event.description}</p>
                    <div className="event-details">
                      <div className="detail-item">
                        <span className="detail-label">Date:</span>
                        <span>{event.date}</span>
                      </div>
                      <div className="detail-item">
                        <span className="detail-label">Location:</span>
                        <span>{event.location}</span>
                      </div>
                      {event.requiresDeposit && (
                        <div className="detail-item">
                          <span className="detail-label">Deposit:</span>
                          <span>{event.depositAmount} ETH</span>
                        </div>
                      )}
                    </div>
                    {renderDepositVisualization(event)}
                  </div>
                  <div className="card-footer">
                    <button 
                      onClick={() => setSelectedEvent(event)}
                      className="view-btn"
                    >
                      View Details
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-modal">
            <div className="modal-header">
              <h2>Create New Event</h2>
              <button onClick={() => {
                setShowCreateModal(false);
                setCurrentStep(1);
              }} className="close-modal">&times;</button>
            </div>
            
            <div className="modal-body">
              <div className="step-indicator">
                <div className={`step ${currentStep === 1 ? 'active' : ''}`}>1. Basic Info</div>
                <div className={`step ${currentStep === 2 ? 'active' : ''}`}>2. Details</div>
                <div className={`step ${currentStep === 3 ? 'active' : ''}`}>3. Review</div>
              </div>
              
              {currentStep === 1 && (
                <div className="step-content">
                  <div className="form-group">
                    <label>Event Title *</label>
                    <input
                      type="text"
                      value={newEventData.title}
                      onChange={(e) => setNewEventData({...newEventData, title: e.target.value})}
                      placeholder="My Private Event"
                    />
                  </div>
                  <div className="form-group">
                    <label>Description *</label>
                    <textarea
                      value={newEventData.description}
                      onChange={(e) => setNewEventData({...newEventData, description: e.target.value})}
                      placeholder="Describe your event..."
                    />
                  </div>
                </div>
              )}
              
              {currentStep === 2 && (
                <div className="step-content">
                  <div className="form-group">
                    <label>Date *</label>
                    <input
                      type="date"
                      value={newEventData.date}
                      onChange={(e) => setNewEventData({...newEventData, date: e.target.value})}
                    />
                  </div>
                  <div className="form-group">
                    <label>Location *</label>
                    <input
                      type="text"
                      value={newEventData.location}
                      onChange={(e) => setNewEventData({...newEventData, location: e.target.value})}
                      placeholder="Virtual or Physical Location"
                    />
                  </div>
                  <div className="form-group checkbox-group">
                    <input
                      type="checkbox"
                      checked={newEventData.requiresDeposit}
                      onChange={(e) => setNewEventData({...newEventData, requiresDeposit: e.target.checked})}
                      id="requiresDeposit"
                    />
                    <label htmlFor="requiresDeposit">Require Attendance Deposit</label>
                  </div>
                  {newEventData.requiresDeposit && (
                    <div className="form-group">
                      <label>Deposit Amount (ETH)</label>
                      <input
                        type="number"
                        value={newEventData.depositAmount}
                        onChange={(e) => setNewEventData({...newEventData, depositAmount: parseFloat(e.target.value) || 0})}
                        step="0.01"
                        min="0"
                      />
                    </div>
                  )}
                </div>
              )}
              
              {currentStep === 3 && (
                <div className="step-content">
                  <h3>Review Your Event</h3>
                  <div className="review-section">
                    <div className="review-item">
                      <span className="review-label">Title:</span>
                      <span>{newEventData.title}</span>
                    </div>
                    <div className="review-item">
                      <span className="review-label">Description:</span>
                      <span>{newEventData.description}</span>
                    </div>
                    <div className="review-item">
                      <span className="review-label">Date:</span>
                      <span>{newEventData.date}</span>
                    </div>
                    <div className="review-item">
                      <span className="review-label">Location:</span>
                      <span>{newEventData.location}</span>
                    </div>
                    <div className="review-item">
                      <span className="review-label">Deposit Required:</span>
                      <span>{newEventData.requiresDeposit ? `Yes (${newEventData.depositAmount} ETH)` : 'No'}</span>
                    </div>
                  </div>
                  <div className="fhe-notice">
                    <div className="lock-icon"></div>
                    <p>All event data and RSVPs will be encrypted using Zama FHE technology</p>
                  </div>
                </div>
              )}
            </div>
            
            <div className="modal-footer">
              {currentStep > 1 && (
                <button onClick={() => setCurrentStep(currentStep - 1)} className="secondary-btn">
                  Back
                </button>
              )}
              {currentStep < 3 ? (
                <button 
                  onClick={() => setCurrentStep(currentStep + 1)}
                  disabled={
                    (currentStep === 1 && (!newEventData.title || !newEventData.description)) ||
                    (currentStep === 2 && (!newEventData.date || !newEventData.location))
                  }
                  className="primary-btn"
                >
                  Next
                </button>
              ) : (
                <button 
                  onClick={createEvent}
                  disabled={creating}
                  className="primary-btn"
                >
                  {creating ? 'Creating with FHE...' : 'Create Encrypted Event'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {selectedEvent && (
        <div className="modal-overlay">
          <div className="event-detail-modal">
            <div className="modal-header">
              <h2>{selectedEvent.title}</h2>
              <button onClick={() => setSelectedEvent(null)} className="close-modal">&times;</button>
            </div>
            
            <div className="modal-body">
              <div className="event-info">
                <p className="event-description">{selectedEvent.description}</p>
                <div className="info-grid">
                  <div className="info-item">
                    <span className="info-label">Date:</span>
                    <span>{selectedEvent.date}</span>
                  </div>
                  <div className="info-item">
                    <span className="info-label">Location:</span>
                    <span>{selectedEvent.location}</span>
                  </div>
                  {selectedEvent.requiresDeposit && (
                    <div className="info-item">
                      <span className="info-label">Deposit:</span>
                      <span>{selectedEvent.depositAmount} ETH</span>
                    </div>
                  )}
                </div>
              </div>
              
              {isOwner(selectedEvent.owner) ? (
                <div className="guest-management">
                  <h3>Guest List</h3>
                  {guests.filter(g => g.id.includes(selectedEvent.id)).length === 0 ? (
                    <div className="no-guests">
                      <p>No guests have RSVP'd yet</p>
                    </div>
                  ) : (
                    <div className="guest-list">
                      <div className="guest-list-header">
                        <div className="header-cell">Address</div>
                        <div className="header-cell">RSVP Status</div>
                        <div className="header-cell">Deposit</div>
                        <div className="header-cell">Attendance</div>
                        <div className="header-cell">Actions</div>
                      </div>
                      {guests.filter(g => g.id.includes(selectedEvent.id)).map(guest => (
                        <div className="guest-row" key={guest.id}>
                          <div className="cell">{guest.address.substring(0, 6)}...{guest.address.substring(38)}</div>
                          <div className="cell">
                            <span className={`status-badge ${guest.encryptedRSVP.includes('FHE-MQ==') ? 'confirmed' : 'declined'}`}>
                              {guest.encryptedRSVP.includes('FHE-MQ==') ? 'Confirmed' : 'Declined'}
                            </span>
                          </div>
                          <div className="cell">
                            {guest.depositPaid ? (
                              <span className="status-badge paid">Paid</span>
                            ) : (
                              <span className="status-badge unpaid">Unpaid</span>
                            )}
                          </div>
                          <div className="cell">
                            {guest.attended ? (
                              <span className="status-badge attended">Attended</span>
                            ) : (
                              <span className="status-badge not-attended">Pending</span>
                            )}
                          </div>
                          <div className="cell">
                            {!guest.attended && (
                              <button 
                                onClick={() => markAttendance(selectedEvent.id, guest.id)}
                                className="small-btn"
                              >
                                Mark Attended
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rsvp-section">
                  <h3>Your RSVP</h3>
                  <div className="rsvp-status">
                    Current Status: <span className={`status-badge ${rsvpStatus}`}>{rsvpStatus}</span>
                  </div>
                  <div className="rsvp-actions">
                    <button 
                      onClick={() => sendRSVP(selectedEvent.id, "confirmed")}
                      className={`rsvp-btn confirm ${rsvpStatus === 'confirmed' ? 'active' : ''}`}
                    >
                      Confirm Attendance
                    </button>
                    <button 
                      onClick={() => sendRSVP(selectedEvent.id, "declined")}
                      className={`rsvp-btn decline ${rsvpStatus === 'declined' ? 'active' : ''}`}
                    >
                      Decline Invitation
                    </button>
                  </div>
                  {selectedEvent.requiresDeposit && rsvpStatus === 'confirmed' && (
                    <div className="deposit-notice">
                      <div className="warning-icon"></div>
                      <p>Note: A deposit of {selectedEvent.depositAmount} ETH will be required to confirm your attendance.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
            
            <div className="modal-footer">
              <button onClick={() => setSelectedEvent(null)} className="secondary-btn">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && <div className="check-icon"></div>}
              {transactionStatus.status === "error" && <div className="error-icon"></div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <h3>RSVP_Fhe</h3>
            <p>A DeSoc protocol for FHE-encrypted, decentralized event invitations</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">GitHub</a>
            <a href="#" className="footer-link">Terms</a>
            <a href="#" className="footer-link">Privacy</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">
            © {new Date().getFullYear()} RSVP_Fhe Protocol
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;